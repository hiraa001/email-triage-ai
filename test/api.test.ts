import { beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { loadSamples, setup } from "./helpers.js";

let ctx: ReturnType<typeof setup>;
let ids: Record<string, number>;

beforeEach(async () => {
  ctx = setup();
  ids = await loadSamples(ctx);
});

const TAP = "Dripping tap in bathroom";

describe("read API", () => {
  it("GET /api/health reports demo mode", async () => {
    const res = await request(ctx.app).get("/api/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, demo: true, model: "demo" });
  });

  it("GET /api/emails lists the inbox, most urgent first", async () => {
    const res = await request(ctx.app).get("/api/emails");
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(12);
    expect(res.body.items[0].priority).toBe("urgent");
  });

  it("GET /api/emails filters by category, priority, status and text", async () => {
    const byCat = await request(ctx.app).get("/api/emails?category=complaint");
    expect(byCat.body.items.map((i: { subject: string }) => i.subject)).toEqual([
      "Second missed appointment - JOB-47790",
    ]);
    const urgent = await request(ctx.app).get("/api/emails?priority=urgent");
    expect(urgent.body.items).toHaveLength(3);
    const noDraft = await request(ctx.app).get("/api/emails?status=no_draft");
    expect(noDraft.body.items.map((i: { category: string }) => i.category)).toEqual(["spam"]);
    const search = await request(ctx.app).get("/api/emails?q=gutter");
    expect(search.body.items).toHaveLength(1);
  });

  it("rejects unknown filter values", async () => {
    const res = await request(ctx.app).get("/api/emails?priority=asap");
    expect(res.status).toBe(400);
  });

  it("GET /api/emails/:id returns email, triage, draft and audit", async () => {
    const res = await request(ctx.app).get(`/api/emails/${ids[TAP]}`);
    expect(res.status).toBe(200);
    expect(res.body.email.subject).toBe(TAP);
    expect(res.body.triage.fields.postcode).toBe("HG2 0LE");
    expect(res.body.draft.status).toBe("pending_review");
    expect(res.body.audit.map((a: { action: string }) => a.action)).toContain("triage.completed");
  });

  it("returns 404 for unknown emails and routes, 400 for bad ids", async () => {
    expect((await request(ctx.app).get("/api/emails/9999")).status).toBe(404);
    expect((await request(ctx.app).get("/api/nope")).status).toBe(404);
    expect((await request(ctx.app).get("/api/emails/abc")).status).toBe(400);
  });

  it("serves the dashboard page", async () => {
    const res = await request(ctx.app).get("/");
    expect(res.status).toBe(200);
    expect(res.text).toContain("<title>Inbox Triage</title>");
  });
});

describe("draft approval flow", () => {
  it("edit, then approve: stored as approved with the reviewer's name and audited", async () => {
    const id = ids[TAP];
    const edit = await request(ctx.app)
      .put(`/api/emails/${id}/draft`)
      .set("X-Reviewer", "jo")
      .send({ body: "Dear Grace,\n\nWe will call you to book a visit.\n\nBrightfix Repairs" });
    expect(edit.status).toBe(200);
    expect(edit.body.status).toBe("pending_review");

    const approve = await request(ctx.app)
      .post(`/api/emails/${id}/draft/approve`)
      .set("X-Reviewer", "jo");
    expect(approve.status).toBe(200);
    expect(approve.body).toMatchObject({ status: "approved", reviewer: "jo" });
    expect(approve.body.body).toContain("We will call you to book a visit.");

    const audit = ctx.store.listAudit(id).map((a) => `${a.actor}:${a.action}`);
    expect(audit.slice(0, 2)).toEqual(["jo:draft.approved", "jo:draft.edited"]);
    expect(ctx.store.listAudit(id)[0]?.details).toEqual({ editedByReviewer: true });
  });

  it("approve can carry the final text in one step", async () => {
    const res = await request(ctx.app)
      .post(`/api/emails/${ids[TAP]}/draft/approve`)
      .send({ body: "Final text" });
    expect(res.body).toMatchObject({
      status: "approved",
      body: "Final text",
      reviewer: "reviewer",
    });
  });

  it("reject stores the note; a decided draft cannot be changed again", async () => {
    const id = ids[TAP];
    const reject = await request(ctx.app)
      .post(`/api/emails/${id}/draft/reject`)
      .send({ note: "Customer already called" });
    expect(reject.body).toMatchObject({
      status: "rejected",
      reviewNote: "Customer already called",
    });

    expect((await request(ctx.app).post(`/api/emails/${id}/draft/approve`)).status).toBe(409);
    expect((await request(ctx.app).put(`/api/emails/${id}/draft`).send({ body: "x" })).status).toBe(
      409,
    );
  });

  it("a rejected draft can be regenerated and goes back to review", async () => {
    const id = ids[TAP];
    await request(ctx.app).post(`/api/emails/${id}/draft/reject`).send({});
    const res = await request(ctx.app).post(`/api/emails/${id}/draft/regenerate`);
    expect(res.status).toBe(200);
    expect(res.body.draft.status).toBe("pending_review");
  });

  it("refuses empty drafts and drafts for spam", async () => {
    const empty = await request(ctx.app).put(`/api/emails/${ids[TAP]}/draft`).send({ body: "   " });
    expect(empty.status).toBe(409);
    const spam = ids["Get your repair business to #1 on Google - guaranteed!"];
    expect((await request(ctx.app).post(`/api/emails/${spam}/draft/approve`)).status).toBe(404);
  });

  it("rejects malformed bodies", async () => {
    const res = await request(ctx.app)
      .put(`/api/emails/${ids[TAP]}/draft`)
      .set("Content-Type", "application/json")
      .send("{not json");
    expect(res.status).toBe(400);
  });
});

describe("ingest and re-triage", () => {
  it("POST /api/ingest is idempotent", async () => {
    const res = await request(ctx.app).post("/api/ingest");
    expect(res.body).toEqual({ added: [], skipped: 12, triaged: 0 });
  });

  it("POST /api/emails/:id/triage re-runs triage but never overwrites an approved reply", async () => {
    const id = ids[TAP];
    await request(ctx.app).post(`/api/emails/${id}/draft/approve`).send({ body: "Approved text" });
    const res = await request(ctx.app).post(`/api/emails/${id}/triage`);
    expect(res.status).toBe(200);
    expect(res.body.triage.category).toBe("new_repair_request");
    expect(res.body.draft).toMatchObject({ status: "approved", body: "Approved text" });
    expect(ctx.store.listAudit(id)[0]?.action).toBe("draft.kept");
  });
});
