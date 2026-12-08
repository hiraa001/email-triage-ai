import Anthropic from "@anthropic-ai/sdk";
import type { AppConfig } from "./config.js";
import { AnthropicTriageModel } from "./ai/anthropic.js";
import { FakeTriageModel } from "./ai/fake.js";
import type { TriageModel } from "./ai/model.js";
import { createLogger, type Logger } from "./guardrails/redact.js";
import { FolderSource } from "./ingest/folder.js";
import type { EmailSource } from "./ingest/source.js";
import { TriageStore } from "./storage/db.js";
import { TriagePipeline } from "./triage/pipeline.js";

export interface Services {
  config: AppConfig;
  store: TriageStore;
  model: TriageModel;
  pipeline: TriagePipeline;
  source: EmailSource;
  log: Logger;
}

export function createModel(config: AppConfig): TriageModel {
  if (config.demo) return FakeTriageModel.fromFile(config.fixturesPath);
  if (!config.apiKey) {
    throw new Error(
      "ANTHROPIC_API_KEY is not set. Set it in .env, or run with --demo for offline mode.",
    );
  }
  return new AnthropicTriageModel(new Anthropic({ apiKey: config.apiKey }), {
    model: config.model,
    refusalFallback: config.refusalFallback,
  });
}

/** Composition root: wires the real pieces together from config. */
export function createServices(config: AppConfig, options: { silent?: boolean } = {}): Services {
  const log = createLogger({ redact: config.redactLogs, silent: options.silent ?? false });
  const model = createModel(config);
  const store = new TriageStore(config.dbPath);
  const pipeline = new TriagePipeline(
    store,
    model,
    { maxBodyChars: config.maxBodyChars, businessName: config.businessName },
    log,
  );
  return { config, store, model, pipeline, source: new FolderSource(config.inboxDir), log };
}
