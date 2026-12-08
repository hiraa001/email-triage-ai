#!/usr/bin/env node
import { parseArgs } from "node:util";
import { loadConfig, loadDotEnv } from "./config.js";
import { ingestFrom } from "./ingest/ingest.js";
import { createApp } from "./server/app.js";
import { createServices } from "./services.js";

const USAGE = `Usage: email-triage <command> [options]

Commands:
  serve     Start the dashboard and JSON API
  ingest    Read new emails from the inbox folder, triage them and draft replies

Options:
  --demo        Offline demo mode: recorded results, no API key, in-memory database
  --port <n>    Port for "serve" (default 3000, or PORT)
  --dir <path>  Inbox folder (default samples/emails, or INBOX_DIR)
  -h, --help    Show this help`;

async function main(): Promise<void> {
  loadDotEnv();
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      demo: { type: "boolean" },
      port: { type: "string" },
      dir: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const command = positionals[0] ?? "serve";
  if (values.help || !["serve", "ingest"].includes(command)) {
    console.log(USAGE);
    process.exitCode = values.help ? 0 : 1;
    return;
  }

  const config = loadConfig(process.env, {
    ...(values.demo ? { demo: true } : {}),
    ...(values.port ? { port: Number(values.port) } : {}),
    ...(values.dir ? { inboxDir: values.dir } : {}),
  });
  const services = createServices(config);
  const { store, pipeline, source, log } = services;

  // Both commands start by pulling in anything new from the inbox folder.
  const ingested = await ingestFrom(source, store);
  const triaged = await pipeline.triagePending();
  log.info(
    `Ingested ${ingested.added.length} new email(s), triaged ${triaged}. Model: ${pipeline.modelName}`,
  );

  if (command === "ingest") {
    store.close();
    return;
  }

  const app = createApp({ store, pipeline, source, demo: config.demo, log });
  const server = app.listen(config.port, () => {
    log.info(
      `Dashboard: http://localhost:${config.port}${config.demo ? "  (DEMO MODE: recorded results, nothing is sent)" : ""}`,
    );
  });
  const shutdown = () => {
    server.close(() => store.close());
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
