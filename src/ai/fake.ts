import { readFileSync } from "node:fs";
import { z } from "zod";
import { ModelTriageSchema, type Category, type ModelTriage } from "../domain.js";
import type { EmailForPrompt } from "../guardrails/untrusted.js";
import { fillTemplate } from "../drafts/templates.js";
import { extractWithRules } from "../triage/rules.js";
import type { TriageModel } from "./model.js";
import {
  CLASSIFY_SYSTEM_PROMPT,
  DRAFT_SYSTEM_PROMPT,
  buildClassifyUserMessage,
  buildDraftUserMessage,
  type DraftPromptInput,
} from "./prompts.js";

/** Fixtures keyed by "Subject" so they survive re-ingesting the same samples. */
export const FixtureFileSchema = z.record(z.string(), ModelTriageSchema);

export interface RecordedCall {
  kind: "classify" | "draft";
  system: string;
  user: string;
}

const KEYWORDS: [Category, RegExp][] = [
  ["spam", /\b(seo|unsubscribe|crypto|guaranteed rankings|limited offer|click here)\b/i],
  ["complaint", /\b(complain|complaint|unacceptable|disappointed|nobody turned up|no-?show)\b/i],
  ["invoice_payment", /\b(invoice|payment|paid|refund|remittance|charged)\b/i],
  [
    "appointment_change",
    /\b(reschedule|rearrange|move (my|the) appointment|cancel (my|the) appointment)\b/i,
  ],
  ["quote_request", /\b(quote|estimate|how much)\b/i],
  ["new_repair_request", /\b(broken|leak|repair|not working|fix|no heating|boiler|tap|gas)\b/i],
];

/**
 * Offline stand-in for the model, used by `--demo` and by tests.
 * - Sample emails get hand-written fixture results in the exact shape the
 *   structured output returns (samples/fixtures.json).
 * - Any other email gets a simple keyword guess, so demo ingest still works.
 * - Drafts are the template filled in, with no rewording.
 * It records every prompt it is given, so tests can inspect what a real model
 * would have seen.
 */
export class FakeTriageModel implements TriageModel {
  readonly name = "demo";
  readonly calls: RecordedCall[] = [];

  constructor(private readonly fixtures: Record<string, ModelTriage> = {}) {}

  static fromFile(path: string): FakeTriageModel {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
    return new FakeTriageModel(FixtureFileSchema.parse(raw));
  }

  async classify(email: EmailForPrompt): Promise<ModelTriage> {
    this.calls.push({
      kind: "classify",
      system: CLASSIFY_SYSTEM_PROMPT,
      user: buildClassifyUserMessage(email),
    });
    const fixture = this.fixtures[email.subject];
    return ModelTriageSchema.parse(fixture ?? guess(email));
  }

  async draftReply(input: DraftPromptInput): Promise<string> {
    this.calls.push({
      kind: "draft",
      system: DRAFT_SYSTEM_PROMPT,
      user: buildDraftUserMessage(input),
    });
    return fillTemplate(input.template, input.fields, input.businessName);
  }
}

function guess(email: EmailForPrompt): ModelTriage {
  const text = `${email.subject}\n${email.body}`;
  const category = KEYWORDS.find(([, re]) => re.test(text))?.[0] ?? "general_enquiry";
  const rules = extractWithRules(text);
  return {
    category,
    confidence: 0.5,
    summary: email.subject.slice(0, 200) || "(no subject)",
    customer_name: email.fromName,
    phone: rules.phone ?? null,
    address: null,
    postcode: rules.postcode ?? null,
    job_reference: rules.jobReference ?? null,
    requested_date: null,
    urgency_signals: [],
    suggested_priority: category === "spam" || category === "general_enquiry" ? "low" : "normal",
    priority_reason: "Demo mode keyword guess",
    injection_attempt: false,
  };
}
