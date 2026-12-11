/**
 * JATA AFTERCALL — AI tool registry (pure metadata).
 *
 * Split out of lib/ai-tools.ts so that catalogue, policy and document-model code can read the
 * tool classification without importing a database client or any tool implementation.
 *
 * Classification (unchanged from the merged specification, §9/§10/§11):
 * - READ: products, inventory, pricing, business hours, delivery, FAQs, promotions, payment
 *   status.
 * - WRITE: lead, order, preorder, booking, payment request, human escalation, owner
 *   notification.
 * - HIGH_RISK: refund, cancel order, change price, change inventory, modify business
 *   configuration. These require explicit server-side owner/admin authorization and are
 *   NEVER executable by a customer conversation prompt — or by a workflow node.
 */

export type ToolPermissionCategory = "READ" | "WRITE" | "HIGH_RISK";

export const AI_TOOL_REGISTRY = {
  // READ tools
  get_business_hours: { category: "READ" as const, description: "Get configured opening hours and location" },
  search_products: { category: "READ" as const, description: "Search products and services in the business catalogue" },
  get_product: { category: "READ" as const, description: "Get authoritative details and price for a specific product" },
  check_inventory: { category: "READ" as const, description: "Check current authoritative inventory and stock status" },
  calculate_order: { category: "READ" as const, description: "Deterministically calculate order subtotal, delivery, discount, tax, and total" },
  get_delivery_fee: { category: "READ" as const, description: "Check if a delivery zone is supported and get its configured fee" },
  get_faqs: { category: "READ" as const, description: "Retrieve approved FAQs and knowledge" },
  get_promotions: { category: "READ" as const, description: "Get explicitly configured active promotions/offers" },
  get_payment_methods: { category: "READ" as const, description: "Get public merchant payment instructions (never secrets)" },
  check_payment_status: { category: "READ" as const, description: "Verify payment status from authoritative server records" },

  // WRITE tools
  create_lead: { category: "WRITE" as const, description: "Capture a customer lead or inquiry" },
  create_order: { category: "WRITE" as const, description: "Create a customer order with authoritative pricing" },
  create_preorder: { category: "WRITE" as const, description: "Create a clearly labeled pre-order for an eligible product" },
  create_booking: { category: "WRITE" as const, description: "Create a service booking request" },
  create_payment_request: { category: "WRITE" as const, description: "Initiate a server-side payment request for an order" },
  request_human: { category: "WRITE" as const, description: "Escalate conversation to a human team member" },
  send_owner_notification: { category: "WRITE" as const, description: "Send notification to nominated business recipient" },

  // HIGH_RISK tools (never executable by customer AI prompts or workflow nodes)
  refund: { category: "HIGH_RISK" as const, description: "Process a refund (requires explicit owner/admin authorization)" },
  cancel_order: { category: "HIGH_RISK" as const, description: "Cancel a confirmed order (requires explicit authorization)" },
  change_price: { category: "HIGH_RISK" as const, description: "Change product price (requires explicit owner authorization)" },
  change_inventory: { category: "HIGH_RISK" as const, description: "Modify stock quantity (requires explicit owner authorization)" },
  modify_business_configuration: { category: "HIGH_RISK" as const, description: "Modify business rules or configuration (requires explicit owner authorization)" },
} as const;

export type AIToolName = keyof typeof AI_TOOL_REGISTRY;

export function getToolCategory(tool: AIToolName): ToolPermissionCategory {
  return AI_TOOL_REGISTRY[tool]?.category ?? "HIGH_RISK";
}

/** Tools that a workflow or an unprivileged agent may request. */
export function nonHighRiskToolNames(): AIToolName[] {
  return (Object.keys(AI_TOOL_REGISTRY) as AIToolName[]).filter(
    (tool) => AI_TOOL_REGISTRY[tool].category !== "HIGH_RISK",
  );
}
