import type {
  ExtractedFields,
  ModelTriage,
  PriorityReason,
  TriageResult,
  UrgencySignal,
} from "../domain.js";
import type { TriageModel } from "../ai/model.js";
import { ModelOutputError } from "../ai/model.js";
import { chooseTemplate, fillTemplate } from "../drafts/templates.js";
import { detectInjection, truncateBody } from "../guardrails/untrusted.js";
import type { Logger } from "../guardrails/redact.js";
import type { EmailDetail, TriageStore } from "../storage/db.js";
import { applyRules, combinePriority, extractWithRules } from "./rules.js";

export interface PipelineConfig {
  maxBodyChars: number;
  businessName: string;
}

export class NotFoundError extends Error {}

/**
 * One email in, one triage result and (unless spam) one draft out.
 * The pipeline never sends email: drafts are stored as "pending_review".
 */
export class TriagePipeline {
  constructor(
    private readonly store: TriageStore,
    private readonly model: TriageModel,
    private readonly config: PipelineConfig,
    private readonly log: Logger,
  ) {}

  get modelName(): string {
    return this.model.name;
  }

  async triage(emailId: number, actor = "system"): Promise<EmailDetail> {
    const email = this.store.getEmail(emailId);
    if (!email) throw new NotFoundError(`Email ${emailId} not found`);

    const flags: string[] = [];
    const guardrailReasons: PriorityReason[] = [];
    const fullText = `${email.subject}\n${email.body}`;

    const body = truncateBody(email.body, this.config.maxBodyChars);
    if (body.truncated) flags.push("body_truncated");

    const injection = detectInjection(fullText);

    let ai: ModelTriage | null = null;
    try {
      ai = await this.model.classify({ ...email, body: body.text });
    } catch (err) {
      const reason = err instanceof ModelOutputError ? err.reason : "api_error";
      flags.push(`ai_unavailable:${reason}`);
      this.log.warn(
        `Triage AI call failed for email ${emailId} (${reason}): ${(err as Error).message}`,
      );
    }

    const category = ai?.category ?? "general_enquiry";
    const rule = applyRules(fullText, category);

    const injectionSuspected = injection.suspected || ai?.injection_attempt === true;
    if (injectionSuspected) {
      flags.push("injection_suspected");
      guardrailReasons.push({
        source: "guardrail",
        code: "injection:model_priority_ignored",
        detail: `Email appears to contain instructions for the AI (${[
          ...injection.matches,
          ...(ai?.injection_attempt ? ["model_reported"] : []),
        ]
          .map((m) => m.replaceAll("_", " "))
          .join(", ")}). The model's priority suggestion was ignored; rules decide.`,
        priority: rule.priority,
      });
    }

    const modelSuggestion =
      ai && !injectionSuspected
        ? { priority: ai.suggested_priority, reason: ai.priority_reason }
        : null;
    const combined = combinePriority(rule, modelSuggestion, category);

    if (ai && ai.confidence < 0.6) flags.push("low_confidence");

    const result: TriageResult = {
      category,
      confidence: ai?.confidence ?? 0,
      summary: ai?.summary ?? "AI triage unavailable. Please read and categorise manually.",
      fields: mergeFields(ai, extractWithRules(fullText), rule.signals),
      priority: combined.priority,
      rulePriority: rule.priority,
      modelPriority: ai?.suggested_priority ?? null,
      reasons: [...combined.reasons, ...guardrailReasons],
      flags,
      model: this.model.name,
    };

    this.store.saveTriage(emailId, result);
    this.store.audit(actor, "triage.completed", emailId, {
      category: result.category,
      priority: result.priority,
      model: result.model,
      flags: result.flags,
    });

    await this.createDraft(emailId, result, ai !== null, actor);
    return this.store.getDetail(emailId) as EmailDetail;
  }

  /** Draft (or re-draft) a reply. Always stored as pending_review. */
  async createDraft(
    emailId: number,
    triage: TriageResult,
    useAi = true,
    actor = "system",
  ): Promise<void> {
    const email = this.store.getEmail(emailId);
    if (!email) throw new NotFoundError(`Email ${emailId} not found`);

    // A person already approved a reply: never overwrite it automatically.
    if (this.store.getDraft(emailId)?.status === "approved") {
      this.store.audit(actor, "draft.kept", emailId, { reason: "already approved" });
      return;
    }

    const template = chooseTemplate(triage.category, triage.fields);
    if (!template) {
      this.store.audit(actor, "draft.skipped", emailId, { reason: "spam" });
      return;
    }

    let body: string | null = null;
    let source = "ai";
    if (useAi) {
      try {
        body = await this.model.draftReply({
          email: { ...email, body: truncateBody(email.body, this.config.maxBodyChars).text },
          category: triage.category,
          fields: triage.fields,
          template,
          businessName: this.config.businessName,
        });
      } catch (err) {
        this.log.warn(`Draft AI call failed for email ${emailId}: ${(err as Error).message}`);
      }
    }
    if (!body) {
      body = fillTemplate(template, triage.fields, this.config.businessName);
      source = "template";
    }

    this.store.saveDraft(emailId, body);
    this.store.audit(actor, "draft.created", emailId, { source, model: this.model.name });
  }

  /** Triage every email that has not been triaged yet. */
  async triagePending(actor = "system"): Promise<number> {
    const ids = this.store.listUntriagedIds();
    for (const id of ids) await this.triage(id, actor);
    return ids.length;
  }
}

function mergeFields(
  ai: ModelTriage | null,
  rules: Partial<ExtractedFields>,
  ruleSignals: UrgencySignal[],
): ExtractedFields {
  const signals = new Set<UrgencySignal>([...(ai?.urgency_signals ?? []), ...ruleSignals]);
  return {
    customerName: ai?.customer_name ?? null,
    phone: ai?.phone ?? rules.phone ?? null,
    address: ai?.address ?? null,
    postcode: ai?.postcode ?? rules.postcode ?? null,
    jobReference: ai?.job_reference ?? rules.jobReference ?? null,
    requestedDate: ai?.requested_date ?? null,
    urgencySignals: [...signals],
  };
}
