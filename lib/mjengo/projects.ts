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

/** The page loader is called only after the parent MJENGO layout has verified tenant access. */
export async function loadMjengoProjects(businessId: string) {
  try {
    const rows = await (prisma as any).mjengoProject.findMany({
      where: { businessId },
      orderBy: [{ updatedAt: "desc" }, { createdAt: "desc" }],
      take: 100,
      select: {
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
        budgetKES: true,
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
            estimatedCostKES: true,
            actualCostKES: true,
            updatedAt: true,
          },
        },
        costs: {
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
        },
      },
    });
    const projects = rows.map((project: any) => {
      const actualCostKES = project.costs.reduce((sum: number, cost: any) => sum + Number(cost.amountKES || 0), 0);
      const completedTasks = project.tasks.filter((task: any) => task.status === "DONE").length;
      return {
        ...project,
        actualCostKES,
        remainingBudgetKES: Number(project.budgetKES) - actualCostKES,
        completedTasks,
        taskCount: project.tasks.length,
      };
    });
    return { available: true as const, projects };
  } catch {
    return { available: false as const, projects: [] as any[] };
  }
}
