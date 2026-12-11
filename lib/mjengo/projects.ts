import prisma from "@/lib/db";

export const MJENGO_PROJECT_STATUSES = ["PLANNED", "ACTIVE", "ON_HOLD", "COMPLETED", "CANCELLED"] as const;
export const MJENGO_TASK_STATUSES = ["TODO", "IN_PROGRESS", "BLOCKED", "DONE"] as const;
export const MJENGO_TASK_PRIORITIES = ["LOW", "NORMAL", "HIGH", "URGENT"] as const;
export const MJENGO_PROJECT_COST_CATEGORIES = ["MATERIALS", "LABOUR", "EQUIPMENT", "TRANSPORT", "OTHER"] as const;

export type MjengoProjectStatus = (typeof MJENGO_PROJECT_STATUSES)[number];
export type MjengoTaskStatus = (typeof MJENGO_TASK_STATUSES)[number];
export type MjengoTaskPriority = (typeof MJENGO_TASK_PRIORITIES)[number];
export type MjengoProjectCostCategory = (typeof MJENGO_PROJECT_COST_CATEGORIES)[number];

export function parsePositiveInteger(value: unknown, allowZero = false): number | null {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) return null;
  if (value < (allowZero ? 0 : 1) || value > 2_000_000_000) return null;
  return value;
}

export function parseProjectDate(value: unknown): Date | null | undefined {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || value.length > 40) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export function safeProjectText(value: unknown, max: number, required = false): string | null | undefined {
  if (value === null || value === undefined || value === "") return required ? undefined : null;
  if (typeof value !== "string") return undefined;
  const normalized = value.trim();
  if (!normalized || normalized.length > max) return undefined;
  return normalized;
}

/** Financial columns are not selected at all unless the caller has finance-read permission. */
export async function loadMjengoProjects(
  businessId: string,
  options: { includeFinancials?: boolean } = {},
) {
  const includeFinancials = options.includeFinancials === true;
  try {
    const projectSelect: Record<string, any> = {
      id: true,
      code: true,
      name: true,
      description: true,
      clientName: true,
      siteAddress: true,
      status: true,
      plannedStartAt: true,
      plannedEndAt: true,
      actualStartAt: true,
      actualEndAt: true,
      createdAt: true,
      updatedAt: true,
      tasks: {
        orderBy: [{ dueAt: "asc" }, { createdAt: "asc" }],
        take: 100,
        select: {
          id: true,
          title: true,
          description: true,
          status: true,
          priority: true,
          assignedToName: true,
          plannedStartAt: true,
          dueAt: true,
          completedAt: true,
          updatedAt: true,
        },
      },
    };
    if (includeFinancials) {
      projectSelect.budgetKES = true;
      projectSelect.tasks.select.estimatedCostKES = true;
      projectSelect.tasks.select.actualCostKES = true;
      projectSelect.costs = {
        orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }],
        take: 100,
        select: {
          id: true,
          category: true,
          description: true,
          amountKES: true,
          occurredAt: true,
          reference: true,
        },
      };
    }

    const [rows, costTotals, taskTotals] = await Promise.all([
      (prisma as any).mjengoProject.findMany({
        where: { businessId },
        orderBy: [{ updatedAt: "desc" }, { createdAt: "desc" }],
        take: 100,
        select: projectSelect,
      }),
      includeFinancials
        ? (prisma as any).mjengoProjectCost.groupBy({
            by: ["projectId"],
            where: { businessId },
            _sum: { amountKES: true },
          })
        : Promise.resolve([]),
      (prisma as any).mjengoProjectTask.groupBy({
        by: ["projectId", "status"],
        where: { businessId },
        _count: { _all: true },
      }),
    ]);

    const costsByProject = new Map<string, number>(
      costTotals.map((row: any) => [row.projectId, Number(row._sum.amountKES ?? 0)]),
    );
    const tasksByProject = new Map<string, { total: number; completed: number }>();
    for (const row of taskTotals) {
      const counts = tasksByProject.get(row.projectId) ?? { total: 0, completed: 0 };
      const count = Number(row._count?._all ?? 0);
      counts.total += count;
      if (row.status === "DONE") counts.completed += count;
      tasksByProject.set(row.projectId, counts);
    }

    const projects = rows.map((project: any) => {
      const actualCostKES = includeFinancials ? costsByProject.get(project.id) ?? 0 : null;
      const budgetKES = includeFinancials ? Number(project.budgetKES) : null;
      const taskCounts = tasksByProject.get(project.id) ?? { total: 0, completed: 0 };
      return {
        ...project,
        tasks: project.tasks.map((task: any) => ({
          ...task,
          estimatedCostKES: includeFinancials ? Number(task.estimatedCostKES ?? 0) : null,
          actualCostKES: includeFinancials ? Number(task.actualCostKES ?? 0) : null,
        })),
        budgetKES,
        costs: includeFinancials ? project.costs : [],
        actualCostKES,
        remainingBudgetKES: includeFinancials && actualCostKES !== null && budgetKES !== null
          ? budgetKES - actualCostKES
          : null,
        completedTasks: taskCounts.completed,
        taskCount: taskCounts.total,
      };
    });
    return { available: true as const, projects };
  } catch {
    return { available: false as const, projects: [] as any[] };
  }
}

export async function loadMjengoProjectSummary(
  businessId: string,
  options: { includeFinancials?: boolean } = {},
) {
  const includeFinancials = options.includeFinancials === true;
  try {
    const [total, active, planned, costs] = await Promise.all([
      (prisma as any).mjengoProject.count({ where: { businessId } }),
      (prisma as any).mjengoProject.count({ where: { businessId, status: "ACTIVE" } }),
      (prisma as any).mjengoProject.count({ where: { businessId, status: "PLANNED" } }),
      includeFinancials
        ? (prisma as any).mjengoProjectCost.aggregate({ where: { businessId }, _sum: { amountKES: true } })
        : Promise.resolve(null),
    ]);
    return {
      available: true as const,
      total,
      active,
      planned,
      actualCostKES: includeFinancials ? Number(costs?._sum?.amountKES ?? 0) : null,
    };
  } catch {
    return { available: false as const, total: null, active: null, planned: null, actualCostKES: null };
  }
}
