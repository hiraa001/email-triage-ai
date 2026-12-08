import { existsSync } from "node:fs";

export interface AppConfig {
  demo: boolean;
  apiKey: string | undefined;
  model: string;
  refusalFallback: boolean;
  port: number;
  dbPath: string;
  inboxDir: string;
  fixturesPath: string;
  maxBodyChars: number;
  redactLogs: boolean;
  businessName: string;
}

export const DEFAULT_MODEL = "claude-sonnet-5-5";

function flag(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(value.toLowerCase());
}

function int(value: string | undefined, fallback: number): number {
  const n = Number.parseInt(value ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  overrides: Partial<AppConfig> = {},
): AppConfig {
  const demo = overrides.demo ?? flag(env.DEMO, false);
  return {
    demo,
    apiKey: env.ANTHROPIC_API_KEY || undefined,
    model: env.ANTHROPIC_MODEL || DEFAULT_MODEL,
    refusalFallback: flag(env.ANTHROPIC_REFUSAL_FALLBACK, true),
    port: int(env.PORT, 3000),
    // Demo mode starts fresh in memory every time, so it never mixes with real data.
    dbPath: env.DB_PATH || (demo ? ":memory:" : "data/triage.db"),
    inboxDir: env.INBOX_DIR || "samples/emails",
    fixturesPath: env.FIXTURES_PATH || "samples/fixtures.json",
    maxBodyChars: int(env.MAX_BODY_CHARS, 8000),
    redactLogs: flag(env.LOG_REDACT_PII, true),
    businessName: env.BUSINESS_NAME || "Brightfix Repairs",
    ...overrides,
  };
}

/** Load .env if present (Node 20.12+ has this built in). */
export function loadDotEnv(path = ".env"): void {
  if (existsSync(path)) process.loadEnvFile(path);
}
