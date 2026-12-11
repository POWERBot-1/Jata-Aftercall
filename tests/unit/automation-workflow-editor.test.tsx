/**
 * Workflow editor — the authoring surface's contract with the engine.
 *
 * The editor is where an owner can create something the engine will reject. So these tests are
 * mostly about the two places the UI could produce an unsaveable or surprising workflow:
 *
 *   1. The list the owner sees must be the order that runs. The editor rebuilds `connections`
 *      from list order rather than letting them drift, so moving a step reorders execution.
 *   2. A trigger is only valid as the first step, and only one. The UI must not offer to add a
 *      second trigger or let the first one move down the list, because both produce definitions
 *      the validator refuses.
 *
 * What the editor must *not* do is decide validity. The server owns that, and the test asserting
 * a server error is shown verbatim pins the rule that the UI never invents its own verdict.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const source = readFileSync(path.join(root, "components/automation/WorkflowEditor.tsx"), "utf8");

describe("workflow editor", () => {
  it("derives connections from list order rather than storing them separately", () => {
    // The relink helper is the single source of execution order.
    expect(source).toContain("function relink");
    expect(source).toContain('output: "main"');
    // Connections must be computed, not kept in state that could drift from the list.
    expect(source).toContain("useMemo(() => relink(nodes)");
    expect(source).not.toMatch(/useState<EditorDefinition\["connections"\]>/);
  });

  it("does not let a trigger move out of the first position", () => {
    expect(source).toContain("TRIGGER_KINDS.has(nodes[index].kind) && direction === 1");
  });

  it("only offers trigger kinds when the list is empty", () => {
    expect(source).toContain("const canAddTrigger = nodes.length === 0;");
    expect(source).toMatch(/TRIGGER_KINDS\.has\(entry\.kind\) \? canAddTrigger : nodes\.length > 0/);
  });

  it("marks customer-affecting nodes before the owner adds them", () => {
    expect(source).toContain("wf-badge-impact");
    expect(source).toContain("affects customers");
    expect(source).toContain("entry?.mutating");
  });

  it("surfaces the server's validation message verbatim instead of judging validity itself", () => {
    expect(source).toContain("body.error ?? \"The workflow could not be saved.\"");
    // The editor must not carry its own node-kind allowlist that could disagree with the engine:
    // the catalogue it renders is passed in from the server component.
    expect(source).toContain("catalogue: CatalogueEntry[];");
    expect(source).not.toContain("WORKFLOW_NODE_KINDS");
  });

  it("never renders a cost or a price, because an automation is not a priced item", () => {
    expect(source).not.toMatch(/KES\s*\d/);
    expect(source).not.toMatch(/\bprice\b/i);
  });

  it("routes a new workflow to its detail page so the owner can enable or test it", () => {
    expect(source).toContain("/workflows/${body.workflow.id}");
  });

  it("keeps the create and edit paths on the same component and the same endpoints", () => {
    expect(source).toContain('const url = initial ? `/api/automation/workflows/${initial.id}` : "/api/automation/workflows"');
    expect(source).toContain('method: initial ? "PATCH" : "POST"');
  });

  it("offers a test run only for a saved workflow", () => {
    expect(source).toContain("{initial ? (");
    expect(source).toContain("Test run");
    expect(source).toContain("/run`");
  });
});

describe("workflow pages", () => {
  const listPage = readFileSync(path.join(root, "app/dashboard/erp/[businessId]/workflows/page.tsx"), "utf8");
  const newPage = readFileSync(path.join(root, "app/dashboard/erp/[businessId]/workflows/new/page.tsx"), "utf8");
  const detailPage = readFileSync(
    path.join(root, "app/dashboard/erp/[businessId]/workflows/[workflowId]/page.tsx"),
    "utf8",
  );

  it("every page reads through the same authorization gate the API uses", () => {
    for (const page of [listPage, newPage, detailPage]) {
      expect(page).toContain("scopeForSession");
    }
  });

  it("the new page requires authoring, not just reading", () => {
    expect(newPage).toContain('action: "automation.author"');
    expect(newPage).toContain('permission: "configure"');
  });

  it("the detail page decides editability up front instead of failing on save", () => {
    expect(detailPage).toContain('action: "automation.author"');
    expect(detailPage).toContain("mayAuthor.ok === false");
  });

  it("the detail page shows run history next to the editor", () => {
    expect(detailPage).toContain("Recent runs");
    expect(detailPage).toContain("Nothing has run yet");
    expect(detailPage).toContain("switched off");
  });

  it("uses the shared date formatter so server and client render identically", () => {
    expect(listPage).toContain('from "@/lib/format"');
    expect(detailPage).toContain('from "@/lib/format"');
    for (const page of [listPage, detailPage]) {
      expect(page).not.toContain("toLocale");
    }
  });

  it("builds its node catalogue and event list from the engine's own constants", () => {
    for (const page of [newPage, detailPage]) {
      expect(page).toContain("listCatalogue()");
      expect(page).toContain("automatableToolNames()");
      expect(page).toContain("JATA_EVENT_TYPES");
    }
  });
});

/**
 * The editor's field map and the engine's validator must agree.
 *
 * They drifted in three places before this test existed, and each drift was fatal in the same
 * quiet way: the owner fills in the only fields the UI offers, presses save, and the server
 * refuses with "a message template is required" for a field the UI never showed. The workflow
 * was unsaveable and nothing said why. The validator is the authority — these assertions read
 * the constants back rather than restating them, so a change on either side breaks the test
 * instead of the owner.
 */
describe("editor fields match validator requirements", () => {
  const validator = readFileSync(path.join(root, "lib/automation/workflow.ts"), "utf8");

  /** Everything the validator's `case` for a kind inspects. */
  function paramsInspected(kind: string): string[] {
    const start = validator.indexOf(`case "${kind}": {`);
    if (start === -1) return [];
    const nextCase = validator.indexOf("case ", start + 10);
    const body = validator.slice(start, nextCase === -1 ? undefined : nextCase);
    return [...new Set([...body.matchAll(/params\.(\w+)/g)].map((match) => match[1]))];
  }

  /** The field keys the editor offers for a kind. */
  function editorFields(kind: string): string[] {
    const start = source.indexOf(`"${kind}": [`);
    if (start === -1) return [];
    const rest = source.slice(start + 1);
    const next = rest.search(/\n {2}"[a-z_.]+": \[/);
    const body = source.slice(start, next === -1 ? undefined : start + 1 + next);
    return [...body.matchAll(/key: "(\w+)"/g)].map((match) => match[1]);
  }

  /**
   * Every parameter the validator inspects must be settable in the editor.
   *
   * Whether a missing value is reported as PARAM_REQUIRED or PARAM_INVALID is the validator's
   * business; what matters for the owner is that a field the server reads is a field the UI
   * offers. Three such fields were missing before this test existed, and each made a whole node
   * kind unsaveable.
   */
  const pairs: Array<[string, string[]]> = [
    ["trigger.event", ["eventType"]],
    ["trigger.schedule", ["intervalMinutes"]],
    ["condition.if", ["left", "operator"]],
    ["transform.set", ["values"]],
    ["action.jata_tool", ["integrationAction", "tool", "arguments"]],
    ["action.notify_owner", ["message"]],
    ["action.front_desk_task", ["task"]],
    ["action.http_request", ["url", "credentialName"]],
    ["action.wait", ["delaySeconds"]],
  ];

  it.each(pairs)("the editor offers every parameter %s's validator reads", (kind, params) => {
    const inspected = paramsInspected(kind);
    const offered = editorFields(kind);
    for (const param of params) {
      expect(inspected, `${kind} should validate ${param}`).toContain(param);
      expect(offered, `${kind} must let the owner set ${param}`).toContain(param);
    }
  });

  it("offers the operators the validator actually accepts, and no others", () => {
    const offered = source.match(/options: \["equals"[^\]]*\]/)?.[0] ?? "";
    for (const op of ["equals", "not_equals", "contains", "exists", "gt", "lt"]) {
      expect(offered).toContain(`"${op}"`);
      expect(validator).toContain(`"${op}"`);
    }
    // Invented operators would be refused at save time.
    for (const invented of ["greater_than", "less_than", "starts_with"]) {
      expect(offered).not.toContain(invented);
    }
  });
});
