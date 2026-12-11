"use client";

import type { FormEvent } from "react";
import { useState } from "react";
import { useRouter } from "next/navigation";

type Task = {
  id: string;
  title: string;
  status: string;
  priority: string;
  assignedToName: string | null;
  dueAt: string | Date | null;
  estimatedCostKES: number | null;
  actualCostKES: number | null;
  updatedAt: string | Date;
};
type Cost = {
  id: string;
  category: string;
  description: string;
  amountKES: number;
  occurredAt: string | Date;
  reference: string | null;
};
type Project = {
  id: string;
  code: string | null;
  name: string;
  description: string | null;
  clientName: string | null;
  siteAddress: string | null;
  status: string;
  plannedStartAt: string | Date | null;
  plannedEndAt: string | Date | null;
  budgetKES: number | null;
  actualCostKES: number | null;
  remainingBudgetKES: number | null;
  completedTasks: number;
  taskCount: number;
  updatedAt: string | Date;
  tasks: Task[];
  costs: Cost[];
};

const taskStatuses = ["TODO", "IN_PROGRESS", "BLOCKED", "DONE"];
const projectStatuses = ["PLANNED", "ACTIVE", "ON_HOLD", "COMPLETED", "CANCELLED"];
const costCategories = ["MATERIALS", "LABOUR", "EQUIPMENT", "TRANSPORT", "OTHER"];
const money = (value: number) => new Intl.NumberFormat("en-KE", { style: "currency", currency: "KES", maximumFractionDigits: 0 }).format(value);
const dateValue = (value: string | Date | null) => {
  if (!value) return "—";
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString().slice(0, 10);
};
const isoDate = (value: string | Date) => value instanceof Date ? value.toISOString() : new Date(value).toISOString();

export default function MjengoProjectsWorkspace({
  businessId,
  projects,
  unavailable,
  canManage,
  canViewFinancials,
}: {
  businessId: string;
  projects: Project[];
  unavailable: boolean;
  canManage: boolean;
  canViewFinancials: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [costKeys, setCostKeys] = useState<Record<string, string>>({});

  async function send(url: string, method: "POST" | "PATCH", payload: Record<string, unknown>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(url, {
        method,
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "The project action could not be completed.");
      setNotice("Saved.");
      router.refresh();
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The project action could not be completed.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function createProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const ok = await send(`/api/mjengo/${encodeURIComponent(businessId)}/projects`, "POST", {
      name: form.get("name"),
      code: form.get("code"),
      clientName: form.get("clientName"),
      siteAddress: form.get("siteAddress"),
      description: form.get("description"),
      budgetKES: Number(form.get("budgetKES") || 0),
      plannedStartAt: form.get("plannedStartAt") || null,
      plannedEndAt: form.get("plannedEndAt") || null,
    });
    if (ok) formElement.reset();
  }

  async function createTask(event: FormEvent<HTMLFormElement>, projectId: string) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const ok = await send(`/api/mjengo/${encodeURIComponent(businessId)}/projects/${encodeURIComponent(projectId)}/tasks`, "POST", {
      title: form.get("title"),
      priority: form.get("priority"),
      assignedToName: form.get("assignedToName"),
      dueAt: form.get("dueAt") || null,
      estimatedCostKES: Number(form.get("estimatedCostKES") || 0),
    });
    if (ok) formElement.reset();
  }

  async function createCost(event: FormEvent<HTMLFormElement>, projectId: string) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const idempotencyKey = costKeys[projectId] ?? crypto.randomUUID();
    setCostKeys((current) => ({ ...current, [projectId]: idempotencyKey }));
    const ok = await send(`/api/mjengo/${encodeURIComponent(businessId)}/projects/${encodeURIComponent(projectId)}/costs`, "POST", {
      category: form.get("category"),
      description: form.get("description"),
      amountKES: Number(form.get("amountKES")),
      occurredAt: form.get("occurredAt") || null,
      reference: form.get("reference"),
      idempotencyKey,
    });
    if (ok) {
      formElement.reset();
      setCostKeys((current) => ({ ...current, [projectId]: crypto.randomUUID() }));
    }
  }

  return (
    <div className="space-y-6">
      {unavailable ? (
        <p role="alert" className="rounded-sm border border-amber-500 p-3 text-sm">
          Project records are temporarily unavailable. No placeholder project or cost figures are being displayed.
        </p>
      ) : null}
      {error ? <p role="alert" className="rounded-sm border border-red-500 p-3 text-sm">{error}</p> : null}
      {notice ? <p role="status" className="rounded-sm border p-3 text-sm">{notice}</p> : null}

      {canManage ? (
        <section className="rounded-sm border p-4" aria-labelledby="mjengo-project-create">
          <h3 id="mjengo-project-create" className="font-semibold">Create a project</h3>
          <p className="mt-1 text-sm text-muted-foreground">Set the site, client, planned dates and owner-entered budget. This does not initiate a payment.</p>
          <form className="mt-4 grid gap-3 sm:grid-cols-2" onSubmit={createProject}>
            <label className="grid gap-1 text-sm">Project name<input required name="name" maxLength={120} className="rounded-sm border p-2" /></label>
            <label className="grid gap-1 text-sm">Project code<input name="code" maxLength={32} className="rounded-sm border p-2" /></label>
            <label className="grid gap-1 text-sm">Client<input name="clientName" maxLength={120} className="rounded-sm border p-2" /></label>
            <label className="grid gap-1 text-sm">Site / location<input name="siteAddress" maxLength={500} className="rounded-sm border p-2" /></label>
            <label className="grid gap-1 text-sm">Planned start<input type="date" name="plannedStartAt" className="rounded-sm border p-2" /></label>
            <label className="grid gap-1 text-sm">Planned finish<input type="date" name="plannedEndAt" className="rounded-sm border p-2" /></label>
            {canViewFinancials ? <label className="grid gap-1 text-sm">Budget (KES)<input type="number" min="0" max="2000000000" step="1" defaultValue="0" name="budgetKES" className="rounded-sm border p-2" /></label> : null}
            <label className="grid gap-1 text-sm sm:col-span-2">Scope / notes<textarea name="description" maxLength={4000} rows={2} className="rounded-sm border p-2" /></label>
            <button disabled={busy || unavailable} className="rounded-sm bg-black px-4 py-2 text-sm font-medium text-white disabled:opacity-50">Create project</button>
          </form>
        </section>
      ) : (
        <p className="rounded-sm border p-3 text-sm text-muted-foreground">Read-only project access. Only the verified business owner can create projects, change progress or record costs.</p>
      )}

      <section className="space-y-4" aria-labelledby="mjengo-project-list">
        <div className="flex items-end justify-between gap-3">
          <div><h3 id="mjengo-project-list" className="font-semibold">Project register</h3><p className="text-sm text-muted-foreground">{projects.length} project(s) in this business.</p></div>
        </div>
        {projects.map((project) => (
          <article key={project.id} className="rounded-sm border p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-xs uppercase tracking-wide text-muted-foreground">{project.code || "Project"} · {project.status}</p>
                <h4 className="text-lg font-semibold">{project.name}</h4>
                <p className="text-sm text-muted-foreground">{[project.clientName, project.siteAddress].filter(Boolean).join(" · ") || "No client or site recorded"}</p>
              </div>
              {canManage ? (
                <label className="grid gap-1 text-xs">Project status
                  <select value={project.status} disabled={busy || ["COMPLETED", "CANCELLED"].includes(project.status)} onChange={(event) => send(
                    `/api/mjengo/${encodeURIComponent(businessId)}/projects/${encodeURIComponent(project.id)}`,
                    "PATCH",
                    { status: event.target.value, expectedUpdatedAt: isoDate(project.updatedAt) },
                  )} className="rounded-sm border p-2 text-sm">
                    {projectStatuses.map((status) => <option key={status} value={status}>{status.replaceAll("_", " ")}</option>)}
                  </select>
                </label>
              ) : <span className="text-xs text-muted-foreground">{project.status.replaceAll("_", " ")}</span>}
            </div>
            {project.description ? <p className="mt-2 text-sm">{project.description}</p> : null}
            <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
              {canViewFinancials ? (
                <>
                  <div><dt className="text-xs text-muted-foreground">Budget</dt><dd className="font-semibold">{money(project.budgetKES ?? 0)}</dd></div>
                  <div><dt className="text-xs text-muted-foreground">Recorded costs</dt><dd className="font-semibold">{money(project.actualCostKES ?? 0)}</dd></div>
                  <div><dt className="text-xs text-muted-foreground">Budget balance</dt><dd className="font-semibold">{money(project.remainingBudgetKES ?? 0)}</dd></div>
                </>
              ) : null}
              <div><dt className="text-xs text-muted-foreground">Tasks complete</dt><dd className="font-semibold">{project.completedTasks}/{project.taskCount}</dd></div>
            </dl>
            {!canViewFinancials ? <p className="mt-2 text-xs text-muted-foreground">Project budgets and cost details are restricted to business owner/admin roles.</p> : null}
            <p className="mt-2 text-xs text-muted-foreground">Planned: {dateValue(project.plannedStartAt)} → {dateValue(project.plannedEndAt)}</p>

            <div className="mt-5 grid gap-4 lg:grid-cols-2">
              <div>
                <h5 className="font-medium">Work plan</h5>
                <ul className="mt-2 space-y-2 text-sm">
                  {project.tasks.map((task) => (
                    <li key={task.id} className="flex flex-wrap items-center justify-between gap-2 border-t pt-2">
                      <span><strong>{task.title}</strong><span className="block text-xs text-muted-foreground">{task.assignedToName || "Unassigned"} · {task.priority} · due {dateValue(task.dueAt)}{canViewFinancials ? ` · estimate ${money(task.estimatedCostKES ?? 0)}` : ""}</span></span>
                      {canManage ? (
                        <select value={task.status} disabled={busy || ["COMPLETED", "CANCELLED"].includes(project.status) || task.status === "DONE"} onChange={(event) => send(
                          `/api/mjengo/${encodeURIComponent(businessId)}/projects/${encodeURIComponent(project.id)}/tasks/${encodeURIComponent(task.id)}`,
                          "PATCH",
                          { status: event.target.value, expectedUpdatedAt: isoDate(task.updatedAt) },
                        )} className="rounded-sm border p-1 text-xs">
                          {taskStatuses.map((status) => <option key={status} value={status}>{status.replaceAll("_", " ")}</option>)}
                        </select>
                      ) : <span className="text-xs text-muted-foreground">{task.status.replaceAll("_", " ")}</span>}
                    </li>
                  ))}
                  {project.tasks.length === 0 ? <li className="text-muted-foreground">No tasks planned yet.</li> : null}
                </ul>
                {canManage ? (
                  <form className="mt-3 grid gap-2 rounded-sm bg-muted/30 p-3" onSubmit={(event) => createTask(event, project.id)}>
                    <label className="grid gap-1 text-xs">Task title<input required name="title" maxLength={120} className="rounded-sm border p-2 text-sm" /></label>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="grid gap-1 text-xs">Priority<select name="priority" defaultValue="NORMAL" className="rounded-sm border p-2 text-sm">{["LOW","NORMAL","HIGH","URGENT"].map((v) => <option key={v}>{v}</option>)}</select></label>
                      <label className="grid gap-1 text-xs">Due date<input type="date" name="dueAt" className="rounded-sm border p-2 text-sm" /></label>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="grid gap-1 text-xs">Assigned name (snapshot)<input name="assignedToName" maxLength={120} className="rounded-sm border p-2 text-sm" /></label>
                      <label className="grid gap-1 text-xs">Estimated cost (KES)<input type="number" min="0" max="2000000000" step="1" defaultValue="0" name="estimatedCostKES" className="rounded-sm border p-2 text-sm" /></label>
                    </div>
                    <button disabled={busy || ["COMPLETED","CANCELLED"].includes(project.status)} className="justify-self-start rounded-sm border px-3 py-2 text-xs disabled:opacity-50">Add task</button>
                  </form>
                ) : null}
              </div>

              <div>
                <h5 className="font-medium">Resources & cost ledger</h5>
                {canViewFinancials ? (
                  <ul className="mt-2 space-y-2 text-sm">
                    {project.costs.map((cost) => (
                    <li key={cost.id} className="flex justify-between gap-3 border-t pt-2">
                      <span>{cost.description}<span className="block text-xs text-muted-foreground">{cost.category} · {dateValue(cost.occurredAt)}{cost.reference ? ` · ${cost.reference}` : ""}</span></span>
                      <strong className="whitespace-nowrap">{money(cost.amountKES)}</strong>
                    </li>
                  ))}
                    {project.costs.length === 0 ? <li className="text-muted-foreground">No resource costs recorded.</li> : null}
                  </ul>
                ) : <p className="mt-2 text-sm text-muted-foreground">Financial cost details are restricted to business owner/admin roles.</p>}
                {canManage && canViewFinancials ? (
                  <form className="mt-3 grid gap-2 rounded-sm bg-muted/30 p-3" onSubmit={(event) => createCost(event, project.id)}>
                    <label className="grid gap-1 text-xs">Cost category<select name="category" defaultValue="MATERIALS" className="rounded-sm border p-2 text-sm">{costCategories.map((v) => <option key={v}>{v}</option>)}</select></label>
                    <label className="grid gap-1 text-xs">Description<input required name="description" maxLength={1000} className="rounded-sm border p-2 text-sm" /></label>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="grid gap-1 text-xs">Amount (KES)<input required type="number" min="1" max="2000000000" step="1" name="amountKES" className="rounded-sm border p-2 text-sm" /></label>
                      <label className="grid gap-1 text-xs">Date<input type="date" name="occurredAt" className="rounded-sm border p-2 text-sm" /></label>
                    </div>
                    <label className="grid gap-1 text-xs">Reference (optional)<input name="reference" maxLength={120} className="rounded-sm border p-2 text-sm" /></label>
                    <button disabled={busy || ["COMPLETED","CANCELLED"].includes(project.status)} className="justify-self-start rounded-sm border px-3 py-2 text-xs disabled:opacity-50">Record cost</button>
                    <p className="text-xs text-muted-foreground">Cost entries are append-only. Corrections require a separate offsetting record.</p>
                  </form>
                ) : null}
              </div>
            </div>
          </article>
        ))}
        {!unavailable && projects.length === 0 ? <p className="rounded-sm border p-4 text-sm text-muted-foreground">No projects yet. Create the first project above to start planning work.</p> : null}
      </section>
    </div>
  );
}
