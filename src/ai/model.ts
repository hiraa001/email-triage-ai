import type { ModelTriage } from "../domain.js";
import type { DraftPromptInput } from "./prompts.js";
import type { EmailForPrompt } from "../guardrails/untrusted.js";

/**
 * The two AI calls the app makes. The Anthropic implementation and the
 * offline demo implementation both satisfy this, so the pipeline, server and
 * tests never depend on the network.
 */
export interface TriageModel {
  /** Shown in the UI and stored with each result, e.g. "claude-sonnet-5-5" or "demo". */
  readonly name: string;
  classify(email: EmailForPrompt): Promise<ModelTriage>;
  draftReply(input: DraftPromptInput): Promise<string>;
}

/** The model returned something we could not use. Triage falls back to rules only. */
export class ModelOutputError extends Error {
  constructor(
    message: string,
    readonly reason: "refusal" | "invalid_output" | "truncated" | "empty",
  ) {
    super(message);
    this.name = "ModelOutputError";
  }
}
