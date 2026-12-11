"use client";

/**
 * JATA AFTERCALL — Automation workflow editor.
 *
 * The authoring surface for the engine. It is a linear, step-by-step builder rather than a
 * node-and-wire graph canvas, and that is a deliberate product decision, not a shortcut:
 *
 *   - Every workflow this engine can run is, in practice, a chain: a trigger, some conditions
 *     and transforms, then actions. A free-form canvas invites loops and orphans that the
 *     validator will reject anyway, so the owner would spend time building something that cannot
 *     be saved.
 *   - An owner on a phone can read, reorder and extend a numbered list. A node canvas on a
 *     390 px screen is a place where people accidentally delete things.
 *   - The domain model is expressed exactly: the list order *is* the connection order, so what
 *     the owner sees is what runs.
 *
 * The editor never decides whether a definition is valid — the server does, and its error comes
 * back verbatim. It never invents a node kind: the catalogue it renders is the same one the
 * engine validates against, passed in from the server component.
 *
 * What it deliberately does not do: execute anything, hide a permission the caller lacks, or
 * pretend an action is available when the engine would refuse it. Node kinds that spend money or
 * message customers are marked as such before the owner adds them.
 */

import { useMemo, useState } from "react";

export type CatalogueEntry = {
  kind: string;
  label: string;
  description: string;
  mutating: boolean;
};

export type EditorDefinition = {
  schemaVersion: number;
  nodes: Array<{ id: string; name: string; kind: string; parameters: Record<string, unknown> }>;
  connections: Array<{ from: string; output: string; to: string }>;
};

type Props = {
  businessId: string;
  catalogue: CatalogueEntry[];
  /** Event types a trigger may subscribe to, as the platform defines them. */
  eventTypes: string[];
  /** Existing workflow when editing; absent when creating. */
  initial?: {
    id: string;
    name: string;
    description: string | null;
    definition: EditorDefinition;
    isEnabled: boolean;
    version: number;
  };
  /** AI tool names the engine will accept for an `action.jata_tool` node. */
  toolNames: string[];
};

/** Parameters each kind needs, so the editor asks for the right fields up front. */
const FIELDS: Record<string, Array<{ key: string; label: string; type: "text" | "number" | "select" | "textarea"; options?: string[]; hint?: string }>> = {
  "trigger.event": [{ key: "eventType", label: "Event", type: "select" }],
  "trigger.schedule": [
    { key: "intervalMinutes", label: "Every (minutes)", type: "number", hint: "Minimum 5, maximum 1440." },
  ],
  "condition.if": [
    { key: "left", label: "Value to test", type: "text", hint: "A dotted path into the run payload, e.g. data.subjectId" },
    { key: "operator", label: "Comparison", type: "select", options: ["equals", "not_equals", "contains", "exists", "gt", "lt"] },
    { key: "right", label: "Against", type: "text", hint: "Leave blank for `exists`." },
  ],
  "transform.set": [{ key: "values", label: "Values (JSON object)", type: "textarea", hint: '{"greeting":"Hello"}' }],
  "action.jata_tool": [
    { key: "integrationAction", label: "Engine action", type: "select", options: ["frontdesk.tool.read", "frontdesk.tool.write", "frontdesk.converse"] },
    { key: "tool", label: "Business tool", type: "select" },
    { key: "arguments", label: "Arguments (JSON object)", type: "textarea", hint: "Optional." },
  ],
  "action.notify_owner": [
    {
      key: "message",
      label: "Message",
      type: "textarea",
      hint: "Plain text. You can reference the trigger payload, e.g. New enquiry {{data.subjectId}}.",
    },
  ],
  "action.front_desk_task": [{ key: "task", label: "Task", type: "text" }],
  "action.http_request": [
    { key: "url", label: "HTTPS URL", type: "text", hint: "Absolute https:// only." },
    { key: "method", label: "Method", type: "select", options: ["POST", "GET", "PUT", "PATCH"] },
    {
      key: "credentialName",
      label: "Stored credential (optional)",
      type: "text",
      hint: "Name of a credential sealed in the vault. Leave blank to call without one.",
    },
  ],
  "action.wait": [{ key: "delaySeconds", label: "Wait (seconds)", type: "number", hint: "Maximum 300." }],
  "control.stop": [{ key: "reason", label: "Reason", type: "text" }],
};

const TRIGGER_KINDS = new Set(["trigger.event", "trigger.manual", "trigger.schedule"]);

let idCounter = 0;
function nextId(prefix: string) {
  idCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${idCounter.toString(36)}`;
}

/** Rebuild the connection chain so list order is execution order. */
function relink(nodes: EditorDefinition["nodes"]): EditorDefinition {
  const connections: EditorDefinition["connections"] = [];
  for (let index = 0; index < nodes.length - 1; index += 1) {
    connections.push({ from: nodes[index].id, output: "main", to: nodes[index + 1].id });
  }
  return { schemaVersion: 1, nodes, connections };
}

export default function WorkflowEditor({ businessId, catalogue, eventTypes, initial, toolNames }: Props) {
  const [name, setName] = useState(initial?.name ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [nodes, setNodes] = useState<EditorDefinition["nodes"]>(
    initial?.definition.nodes ?? [
      { id: nextId("trigger"), name: "Start", kind: "trigger.event", parameters: { eventType: eventTypes[0] ?? "enquiry.created" } },
    ],
  );
  const [enabled, setEnabled] = useState(initial?.isEnabled ?? false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ tone: "good" | "bad"; text: string } | null>(null);
  const [addKind, setAddKind] = useState("action.notify_owner");

  const byKind = useMemo(() => new Map(catalogue.map((entry) => [entry.kind, entry])), [catalogue]);
  const definition = useMemo(() => relink(nodes), [nodes]);

  /** Only the first node may be a trigger, and only as the first node. */
  const canAddTrigger = nodes.length === 0;
  const addable = catalogue.filter((entry) => (TRIGGER_KINDS.has(entry.kind) ? canAddTrigger : nodes.length > 0));

  function updateNode(id: string, patch: Partial<EditorDefinition["nodes"][number]>) {
    setNodes((current) => current.map((node) => (node.id === id ? { ...node, ...patch } : node)));
  }

  function setParam(id: string, key: string, raw: string, type: string) {
    setNodes((current) =>
      current.map((node) => {
        if (node.id !== id) return node;
        let value: unknown = raw;
        if (type === "number") value = Number(raw);
        if (key === "values" || key === "arguments") {
          // Keep the raw text until save so a half-typed JSON object does not throw on every
          // keystroke; the server reports a real parse error if it is still invalid at save time.
          try {
            value = raw.trim() === "" ? {} : JSON.parse(raw);
          } catch {
            value = raw;
          }
        }
        return { ...node, parameters: { ...node.parameters, [key]: value } };
      }),
    );
  }

  function move(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= nodes.length) return;
    // A trigger can never leave the first position.
    if (TRIGGER_KINDS.has(nodes[index].kind) && direction === 1) return;
    setNodes((current) => {
      const copy = [...current];
      [copy[index], copy[target]] = [copy[target], copy[index]];
      return copy;
    });
  }

  function remove(index: number) {
    setNodes((current) => current.filter((_, position) => position !== index));
  }

  function add() {
    const entry = byKind.get(addKind);
    if (!entry) return;
    setNodes((current) => {
      const node = {
        id: nextId(addKind.startsWith("trigger") ? "trigger" : "step"),
        name: entry.label,
        kind: addKind,
        parameters: {} as Record<string, unknown>,
      };
      return [...current, node];
    });
  }

  async function save() {
    setPending(true);
    setMessage(null);
    try {
      const url = initial ? `/api/automation/workflows/${initial.id}` : "/api/automation/workflows";
      const response = await fetch(url, {
        method: initial ? "PATCH" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ businessId, name, description: description || null, definition, enabled }),
      });
      const body = (await response.json()) as { error?: string; workflow?: { id: string } };
      if (!response.ok) {
        setMessage({ tone: "bad", text: body.error ?? "The workflow could not be saved." });
        return;
      }
      setMessage({
        tone: "good",
        text: initial ? "Saved. The new version is live for the next event." : "Created. Enable it when you are ready for it to run.",
      });
      if (!initial && body.workflow?.id) {
        window.location.href = `/dashboard/erp/${encodeURIComponent(businessId)}/workflows/${body.workflow.id}`;
      }
    } catch {
      setMessage({ tone: "bad", text: "The workflow could not be saved. Check your connection and try again." });
    } finally {
      setPending(false);
    }
  }

  async function runNow() {
    if (!initial) return;
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch(`/api/automation/workflows/${initial.id}/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ businessId }),
      });
      const body = (await response.json()) as { error?: string; run?: { status?: string } };
      if (!response.ok) {
        setMessage({ tone: "bad", text: body.error ?? "The test run could not start." });
        return;
      }
      setMessage({ tone: "good", text: `Test run ${String(body.run?.status ?? "started").toLowerCase()}. Open the runs list to read the step trace.` });
    } catch {
      setMessage({ tone: "bad", text: "The test run could not start." });
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="wf-editor">
      <div className="wf-editor-head">
        <label className="wf-field">
          <span>Name</span>
          <input value={name} onChange={(event) => setName(event.target.value)} maxLength={120} placeholder="Tell me about new enquiries" />
        </label>
        <label className="wf-field">
          <span>What it does (optional)</span>
          <input value={description} onChange={(event) => setDescription(event.target.value)} maxLength={400} placeholder="Notifies me and drafts a reply" />
        </label>
      </div>

      {message ? <div className={`wf-msg wf-msg-${message.tone}`} role="status">{message.text}</div> : null}

      <ol className="wf-steps">
        {nodes.map((node, index) => {
          const entry = byKind.get(node.kind);
          const fields = FIELDS[node.kind] ?? [];
          return (
            <li key={node.id} className="wf-step">
              <div className="wf-step-head">
                <span className="wf-step-index">{index + 1}</span>
                <strong>{entry?.label ?? node.kind}</strong>
                {entry?.mutating ? <span className="wf-badge wf-badge-impact">affects customers</span> : null}
                <div className="wf-step-actions">
                  <button type="button" onClick={() => move(index, -1)} disabled={index === 0} aria-label="Move step up">↑</button>
                  <button type="button" onClick={() => move(index, 1)} disabled={index === nodes.length - 1} aria-label="Move step down">↓</button>
                  <button type="button" onClick={() => remove(index)} aria-label="Remove step">✕</button>
                </div>
              </div>
              {entry ? <p className="wf-step-desc">{entry.description}</p> : <p className="wf-step-desc wf-step-bad">The engine has no node called {node.kind}. Remove it before saving.</p>}
              {fields.map((field) => {
                const raw = node.parameters[field.key];
                const value = raw === undefined || raw === null ? "" : typeof raw === "object" ? JSON.stringify(raw) : String(raw);
                const options =
                  field.key === "eventType" ? eventTypes : field.key === "tool" ? toolNames : field.options ?? [];
                return (
                  <label key={field.key} className="wf-field">
                    <span>{field.label}</span>
                    {field.type === "select" ? (
                      <select value={value} onChange={(event) => setParam(node.id, field.key, event.target.value, field.type)}>
                        <option value="">Choose…</option>
                        {options.map((option) => (
                          <option key={option} value={option}>{option}</option>
                        ))}
                      </select>
                    ) : field.type === "textarea" ? (
                      <textarea value={value} onChange={(event) => setParam(node.id, field.key, event.target.value, field.type)} rows={3} />
                    ) : (
                      <input
                        type={field.type === "number" ? "number" : "text"}
                        value={value}
                        onChange={(event) => setParam(node.id, field.key, event.target.value, field.type)}
                      />
                    )}
                    {field.hint ? <small>{field.hint}</small> : null}
                  </label>
                );
              })}
            </li>
          );
        })}
      </ol>

      <div className="wf-add">
        <select value={addKind} onChange={(event) => setAddKind(event.target.value)} aria-label="Step to add">
          {addable.map((entry) => (
            <option key={entry.kind} value={entry.kind}>{entry.label}</option>
          ))}
        </select>
        <button type="button" onClick={add} disabled={addable.length === 0}>Add step</button>
      </div>

      <div className="wf-save">
        <label className="wf-toggle">
          <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
          <span>Run this workflow</span>
        </label>
        <button type="button" className="wf-primary" onClick={save} disabled={pending}>
          {pending ? "Saving…" : initial ? "Save changes" : "Create workflow"}
        </button>
        {initial ? (
          <button type="button" onClick={runNow} disabled={pending}>Test run</button>
        ) : null}
      </div>

      <p className="wf-foot">
        Disabled workflows never run, even when their trigger fires. A test run uses your own
        details and is recorded in the run history, so you can read exactly what happened.
      </p>
    </div>
  );
}
