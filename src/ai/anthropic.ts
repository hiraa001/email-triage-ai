import type Anthropic from "@anthropic-ai/sdk";
import {
  CATEGORIES,
  ModelTriageSchema,
  PRIORITIES,
  URGENCY_SIGNALS,
  type ModelTriage,
} from "../domain.js";
import type { EmailForPrompt } from "../guardrails/untrusted.js";
import { ModelOutputError, type TriageModel } from "./model.js";
import {
  CLASSIFY_SYSTEM_PROMPT,
  DRAFT_SYSTEM_PROMPT,
  TRIAGE_OUTPUT_SCHEMA,
  buildClassifyUserMessage,
  buildDraftUserMessage,
  type DraftPromptInput,
} from "./prompts.js";

type CreateParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
type BetaMessage = Anthropic.Beta.Messages.BetaMessage;

/** Models that accept the server-side refusal fallback in its "default" form. */
const FALLBACK_MODELS = [
  /^claude-sonnet-5-5/,
  /^claude-opus-5-5/,
  /^claude-opus-5$/,
  /^claude-fable-5-1/,
];

export interface AnthropicModelOptions {
  model: string;
  /** Retry safety-classifier declines on a fallback model (Claude API only). */
  refusalFallback: boolean;
}

function fallbackParams(options: AnthropicModelOptions): Partial<CreateParams> {
  if (!options.refusalFallback || !FALLBACK_MODELS.some((m) => m.test(options.model))) return {};
  return { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" };
}

/**
 * Request for the classification call.
 *
 * Structured outputs (`output_config.format` with a JSON schema) make the
 * model's answer a JSON object that matches TRIAGE_OUTPUT_SCHEMA. This is the
 * documented way to get typed output on current models: forcing a tool call
 * (`tool_choice: {type: "tool"}`) and assistant prefill both return a 400 on
 * Claude Sonnet 5.5. No sampling parameters (temperature/top_p/top_k) are sent.
 */
export function buildClassifyRequest(
  email: EmailForPrompt,
  options: AnthropicModelOptions,
): CreateParams {
  return {
    model: options.model,
    max_tokens: 4096,
    system: CLASSIFY_SYSTEM_PROMPT,
    output_config: {
      // Classification is routine: low effort keeps it fast and cheap.
      effort: "low",
      format: {
        type: "json_schema",
        schema: TRIAGE_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
      },
    },
    messages: [{ role: "user", content: buildClassifyUserMessage(email) }],
    ...fallbackParams(options),
  };
}

export function buildDraftRequest(
  input: DraftPromptInput,
  options: AnthropicModelOptions,
): CreateParams {
  return {
    model: options.model,
    max_tokens: 4096,
    system: DRAFT_SYSTEM_PROMPT,
    output_config: { effort: "medium" },
    messages: [{ role: "user", content: buildDraftUserMessage(input) }],
    ...fallbackParams(options),
  };
}

function checkStop(message: BetaMessage): void {
  if (message.stop_reason === "refusal") {
    throw new ModelOutputError("The model declined this request", "refusal");
  }
  if (message.stop_reason === "max_tokens") {
    throw new ModelOutputError("The model output was cut off (max_tokens)", "truncated");
  }
}

function responseText(message: BetaMessage): string {
  return message.content
    .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();
}

/** Structured outputs don't guarantee enum capitalisation, so match case-insensitively. */
function normaliseEnum<T extends string>(value: unknown, allowed: readonly T[]): unknown {
  if (typeof value !== "string") return value;
  return allowed.find((a) => a.toLowerCase() === value.trim().toLowerCase()) ?? value;
}

/** Parse the JSON answer and validate it with zod (ranges, lengths, enums). */
export function parseClassifyResponse(message: BetaMessage): ModelTriage {
  checkStop(message);
  const text = responseText(message);
  if (!text) throw new ModelOutputError("The model returned no output", "empty");

  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ModelOutputError("The model output was not valid JSON", "invalid_output");
  }
  if (data && typeof data === "object") {
    const d = data as Record<string, unknown>;
    d.category = normaliseEnum(d.category, CATEGORIES);
    d.suggested_priority = normaliseEnum(d.suggested_priority, PRIORITIES);
    if (Array.isArray(d.urgency_signals)) {
      d.urgency_signals = d.urgency_signals.map((s) => normaliseEnum(s, URGENCY_SIGNALS));
    }
  }

  const parsed = ModelTriageSchema.safeParse(data);
  if (!parsed.success) {
    throw new ModelOutputError(
      `Triage output failed validation: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
      "invalid_output",
    );
  }
  return parsed.data;
}

export function parseDraftResponse(message: BetaMessage): string {
  checkStop(message);
  const text = responseText(message);
  if (!text) throw new ModelOutputError("The model returned an empty draft", "empty");
  return text;
}

/** The part of the SDK client this class uses; lets tests pass a stub. */
export interface MessagesClient {
  beta: { messages: { create(params: CreateParams): Promise<BetaMessage> } };
}

export class AnthropicTriageModel implements TriageModel {
  readonly name: string;

  constructor(
    private readonly client: MessagesClient,
    private readonly options: AnthropicModelOptions,
  ) {
    this.name = options.model;
  }

  async classify(email: EmailForPrompt): Promise<ModelTriage> {
    const message = await this.client.beta.messages.create(
      buildClassifyRequest(email, this.options),
    );
    return parseClassifyResponse(message);
  }

  async draftReply(input: DraftPromptInput): Promise<string> {
    const message = await this.client.beta.messages.create(buildDraftRequest(input, this.options));
    return parseDraftResponse(message);
  }
}
