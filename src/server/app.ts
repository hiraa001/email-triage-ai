import express, { type NextFunction, type Request, type Response } from "express";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { CATEGORIES, CATEGORY_LABELS, DRAFT_STATUSES, PRIORITIES } from "../domain.js";
import {
  DraftNotFoundError,
  DraftStateError,
  approveDraft,
  editDraft,
  rejectDraft,
} from "../drafts/review.js";
import type { EmailSource } from "../ingest/source.js";
import { ingestFrom } from "../ingest/ingest.js";
import type { Logger } from "../guardrails/redact.js";
import type { TriageStore } from "../storage/db.js";
import { NotFoundError, type TriagePipeline } from "../triage/pipeline.js";
import { RESPONSE_SLA_HOURS } from "../triage/rules.js";

export interface AppDeps {
  store: TriageStore;
  pipeline: TriagePipeline;
  source: EmailSource;
  demo: boolean;
  log: Logger;
}

const PUBLIC_DIR = fileURLToPath(new URL("../../public/", import.meta.url));

const FilterSchema = z.object({
  category: z.enum(CATEGORIES).optional(),
  priority: z.enum(PRIORITIES).optional(),
  status: z.enum([...DRAFT_STATUSES, "no_draft", "untriaged"]).optional(),
  q: z.string().max(200).optional(),
});
const BodySchema = z.object({ body: z.string() });
const ApproveSchema = z.object({ body: z.string().optional() });
const RejectSchema = z.object({ note: z.string().max(1000).optional() });

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function emailId(req: Request): number {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, "Invalid email id");
  return id;
}

/**
 * Who is acting. In this demo it is a header or the default "reviewer".
 * Behind real authentication, take it from the signed-in user instead.
 */
function reviewer(req: Request): string {
  const name = req.get("x-reviewer")?.trim();
  return name && name.length <= 100 ? name : "reviewer";
}

export function createApp(deps: AppDeps): express.Express {
  const { store, pipeline, source } = deps;
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "100kb" }));

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, demo: deps.demo, model: pipeline.modelName });
  });

  app.get("/api/meta", (_req, res) => {
    res.json({
      demo: deps.demo,
      model: pipeline.modelName,
      categories: CATEGORIES.map((id) => ({ id, label: CATEGORY_LABELS[id] })),
      priorities: PRIORITIES,
      responseSlaHours: RESPONSE_SLA_HOURS,
    });
  });

  app.get("/api/stats", (_req, res) => {
    res.json(store.stats());
  });

  app.get("/api/emails", (req, res) => {
    const parsed = FilterSchema.safeParse(req.query);
    if (!parsed.success) throw new HttpError(400, "Invalid filter");
    res.json({ items: store.listInbox(parsed.data) });
  });

  app.get("/api/emails/:id", (req, res) => {
    const detail = store.getDetail(emailId(req));
    if (!detail) throw new HttpError(404, "Email not found");
    res.json({ ...detail, audit: store.listAudit(detail.email.id) });
  });

  app.post("/api/emails/:id/triage", async (req, res) => {
    res.json(await pipeline.triage(emailId(req), reviewer(req)));
  });

  app.post("/api/emails/:id/draft/regenerate", async (req, res) => {
    const id = emailId(req);
    const triage = store.getTriage(id);
    if (!triage) throw new HttpError(409, "Triage this email first");
    if (store.getDraft(id)?.status === "approved")
      throw new HttpError(409, "Draft is already approved");
    await pipeline.createDraft(id, triage, true, reviewer(req));
    res.json(store.getDetail(id));
  });

  app.put("/api/emails/:id/draft", (req, res) => {
    const { body } = BodySchema.parse(req.body);
    res.json(editDraft(store, emailId(req), body, reviewer(req)));
  });

  app.post("/api/emails/:id/draft/approve", (req, res) => {
    const { body } = ApproveSchema.parse(req.body ?? {});
    res.json(approveDraft(store, emailId(req), reviewer(req), body));
  });

  app.post("/api/emails/:id/draft/reject", (req, res) => {
    const { note } = RejectSchema.parse(req.body ?? {});
    res.json(rejectDraft(store, emailId(req), reviewer(req), note));
  });

  app.post("/api/ingest", async (req, res) => {
    const result = await ingestFrom(source, store, reviewer(req));
    const triaged = await pipeline.triagePending(reviewer(req));
    res.json({ ...result, triaged });
  });

  app.get("/api/audit", (req, res) => {
    const id = req.query.emailId === undefined ? undefined : Number(req.query.emailId);
    if (id !== undefined && !Number.isInteger(id)) throw new HttpError(400, "Invalid emailId");
    res.json({ items: store.listAudit(id) });
  });

  app.use("/api", (_req, _res) => {
    throw new HttpError(404, "Not found");
  });

  app.use(express.static(PUBLIC_DIR));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return void res.status(err.status).json({ error: err.message });
    if (err instanceof z.ZodError)
      return void res.status(400).json({ error: "Invalid request body" });
    if (err instanceof NotFoundError || err instanceof DraftNotFoundError) {
      return void res.status(404).json({ error: err.message });
    }
    if (err instanceof DraftStateError) return void res.status(409).json({ error: err.message });
    if (err instanceof SyntaxError) return void res.status(400).json({ error: "Malformed JSON" });
    deps.log.error(`Unhandled error: ${(err as Error).stack ?? String(err)}`);
    res.status(500).json({ error: "Internal error" });
  });

  return app;
}
