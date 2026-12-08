import { z } from "zod";

/** The seven kinds of email a service business's shared inbox receives. */
export const CATEGORIES = [
  "new_repair_request",
  "complaint",
  "quote_request",
  "invoice_payment",
  "appointment_change",
  "general_enquiry",
  "spam",
] as const;
export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_LABELS: Record<Category, string> = {
  new_repair_request: "New repair request",
  complaint: "Complaint",
  quote_request: "Quote request",
  invoice_payment: "Invoice / payment",
  appointment_change: "Appointment change",
  general_enquiry: "General enquiry",
  spam: "Spam",
};

/** Ordered lowest to highest. */
export const PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type Priority = (typeof PRIORITIES)[number];

export const URGENCY_SIGNALS = [
  "water_leak",
  "no_heating",
  "no_hot_water",
  "gas_smell",
  "electrical_hazard",
  "structural_damage",
  "security_risk",
  "vulnerable_occupant",
] as const;
export type UrgencySignal = (typeof URGENCY_SIGNALS)[number];

/** An email as it arrives from any source (folder, IMAP, API). */
export const IncomingEmailSchema = z.object({
  messageId: z.string().min(1),
  fromName: z.string().nullable(),
  fromAddress: z.string().min(1),
  subject: z.string(),
  body: z.string(),
  receivedAt: z.string(), // ISO 8601
  source: z.string(),
});
export type IncomingEmail = z.infer<typeof IncomingEmailSchema>;

/**
 * What the model must return (structured output, see ai/prompts.ts).
 * Every field is required (nullable where the email may not say), so the
 * same shape works as a structured-output JSON schema and with zod validation.
 */
export const ModelTriageSchema = z
  .object({
    category: z.enum(CATEGORIES),
    confidence: z.number().min(0).max(1),
    summary: z.string().min(1).max(300),
    customer_name: z.string().nullable(),
    phone: z.string().nullable(),
    address: z.string().nullable(),
    postcode: z.string().nullable(),
    job_reference: z.string().nullable(),
    requested_date: z.string().nullable(),
    urgency_signals: z.array(z.enum(URGENCY_SIGNALS)),
    suggested_priority: z.enum(PRIORITIES),
    priority_reason: z.string().max(300),
    injection_attempt: z.boolean(),
  })
  .strict();
export type ModelTriage = z.infer<typeof ModelTriageSchema>;

export interface ExtractedFields {
  customerName: string | null;
  phone: string | null;
  address: string | null;
  postcode: string | null;
  jobReference: string | null;
  requestedDate: string | null;
  urgencySignals: UrgencySignal[];
}

/** One line of the "why is this priority what it is" explanation. */
export interface PriorityReason {
  source: "rule" | "model" | "guardrail";
  code: string;
  detail: string;
  priority: Priority;
}

export interface TriageResult {
  category: Category;
  confidence: number;
  summary: string;
  fields: ExtractedFields;
  priority: Priority;
  rulePriority: Priority;
  modelPriority: Priority | null;
  reasons: PriorityReason[];
  /** Guardrail findings, e.g. "injection_suspected", "body_truncated", "ai_unavailable". */
  flags: string[];
  model: string;
}

export const DRAFT_STATUSES = ["pending_review", "approved", "rejected"] as const;
export type DraftStatus = (typeof DRAFT_STATUSES)[number];

export function priorityRank(p: Priority): number {
  return PRIORITIES.indexOf(p);
}

export function maxPriority(...ps: Priority[]): Priority {
  return ps.reduce((a, b) => (priorityRank(b) > priorityRank(a) ? b : a), "low");
}
