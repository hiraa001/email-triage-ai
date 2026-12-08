import { describe, expect, it } from "vitest";
import { TriageStore } from "../src/storage/db.js";
import type { TriageResult } from "../src/domain.js";
import { FolderSource } from "../src/ingest/folder.js";
import { ingestFrom } from "../src/ingest/ingest.js";
import { SAMPLES_DIR } from "./helpers.js";

const email = {
  messageId: "<a@test>",
  fromName: "Ann",
  fromAddress: "ann@example.com",
  subject: "Broken gate",
  body: "The gate is broken",
  receivedAt: "2026-12-08T09:00:00.000Z",
  source: "test",
};

const triage: TriageResult = {
  category: "new_repair_request",
  confidence: 0.9,
  summary: "Broken gate",
  fields: {
    customerName: "Ann",
    phone: null,
    address: null,
    postcode: null,
    jobReference: null,
    requestedDate: null,
    urgencySignals: [],
  },
  priority: "normal",
  rulePriority: "normal",
  modelPriority: "normal",
  reasons: [
    { source: "rule", code: "baseline:new_repair_request", detail: "", priority: "normal" },
  ],
  flags: [],
  model: "demo",
};

describe("TriageStore", () => {
  it("stores an email once per Message-ID", () => {
    const store = new TriageStore(":memory:");
    const first = store.insertEmail(email);
    const again = store.insertEmail({ ...email, subject: "changed" });
    expect(first.created).toBe(true);
    expect(again).toEqual({ id: first.id, created: false });
    expect(store.getEmail(first.id)?.subject).toBe("Broken gate");
  });

  it("round-trips triage results, including JSON fields", () => {
    const store = new TriageStore(":memory:");
    const { id } = store.insertEmail(email);
    store.saveTriage(id, triage);
    expect(store.getTriage(id)).toMatchObject(triage);
    store.saveTriage(id, { ...triage, priority: "high" });
    expect(store.getTriage(id)?.priority).toBe("high");
  });

  it("keeps the original draft text when a reviewer edits it", () => {
    const store = new TriageStore(":memory:");
    const { id } = store.insertEmail(email);
    store.saveDraft(id, "Original");
    store.updateDraft(id, { body: "Edited", reviewer: "jo" });
    expect(store.getDraft(id)).toMatchObject({
      body: "Edited",
      originalBody: "Original",
      status: "pending_review",
      reviewer: "jo",
    });
  });

  it("filters and sorts the inbox", () => {
    const store = new TriageStore(":memory:");
    const a = store.insertEmail(email).id;
    const b = store.insertEmail({ ...email, messageId: "<b@test>", subject: "Leak" }).id;
    store.insertEmail({ ...email, messageId: "<c@test>", subject: "Untriaged" });
    store.saveTriage(a, triage);
    store.saveTriage(b, { ...triage, priority: "urgent" });
    expect(store.listInbox().map((i) => i.subject)).toEqual(["Leak", "Broken gate", "Untriaged"]);
    expect(store.listInbox({ priority: "urgent" }).map((i) => i.id)).toEqual([b]);
    expect(store.listInbox({ status: "untriaged" }).map((i) => i.subject)).toEqual(["Untriaged"]);
    expect(store.listInbox({ q: "leak" }).map((i) => i.id)).toEqual([b]);
  });

  it("writes an audit trail, newest first", () => {
    const store = new TriageStore(":memory:");
    const { id } = store.insertEmail(email);
    store.audit("system", "email.ingested", id);
    store.audit("jo", "draft.approved", id, { editedByReviewer: false });
    const log = store.listAudit(id);
    expect(log.map((e) => e.action)).toEqual(["draft.approved", "email.ingested"]);
    expect(log[0]).toMatchObject({ actor: "jo", details: { editedByReviewer: false } });
  });
});

describe("folder ingest", () => {
  it("reads all 12 .eml and .json samples, and skips them the second time", async () => {
    const store = new TriageStore(":memory:");
    const source = new FolderSource(SAMPLES_DIR);
    const first = await ingestFrom(source, store);
    expect(first.added).toHaveLength(12);
    const again = await ingestFrom(source, store);
    expect(again).toEqual({ added: [], skipped: 12 });

    const leak = store.listInbox({ q: "kitchen ceiling" })[0];
    const detail = store.getEmail(leak!.id);
    expect(detail).toMatchObject({
      fromName: "Priya Shah",
      fromAddress: "priya.shah@example.com",
      messageId: "<sample-01@demo.email-triage-ai>",
      receivedAt: "2026-12-08T07:42:10.000Z",
    });
    expect(detail?.body).toContain("Water is pouring through the kitchen ceiling");
  });
});
