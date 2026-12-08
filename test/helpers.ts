import { FakeTriageModel } from "../src/ai/fake.js";
import type { TriageModel } from "../src/ai/model.js";
import { createLogger } from "../src/guardrails/redact.js";
import { FolderSource } from "../src/ingest/folder.js";
import { ingestFrom } from "../src/ingest/ingest.js";
import { createApp } from "../src/server/app.js";
import { TriageStore } from "../src/storage/db.js";
import { TriagePipeline } from "../src/triage/pipeline.js";

export const SAMPLES_DIR = "samples/emails";
export const FIXTURES = "samples/fixtures.json";

export function setup(model: TriageModel = FakeTriageModel.fromFile(FIXTURES)) {
  const store = new TriageStore(":memory:");
  const log = createLogger({ redact: true, silent: true });
  const pipeline = new TriagePipeline(
    store,
    model,
    { maxBodyChars: 8000, businessName: "Brightfix Repairs" },
    log,
  );
  const source = new FolderSource(SAMPLES_DIR);
  const app = createApp({ store, pipeline, source, demo: true, log });
  return { store, pipeline, source, app, model };
}

/** Ingest and triage all samples; returns email ids keyed by subject. */
export async function loadSamples(ctx: ReturnType<typeof setup>): Promise<Record<string, number>> {
  await ingestFrom(ctx.source, ctx.store);
  await ctx.pipeline.triagePending();
  return Object.fromEntries(ctx.store.listInbox().map((i) => [i.subject, i.id]));
}
