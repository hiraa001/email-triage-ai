import { describe, expect, it } from "vitest";
import { FakeTriageModel } from "../src/ai/fake.js";
import { ModelOutputError, type TriageModel } from "../src/ai/model.js";
import { CLASSIFY_SYSTEM_PROMPT } from "../src/ai/prompts.js";
import type { ModelTriage } from "../src/domain.js";
import { FIXTURES, loadSamples, setup } from "./helpers.js";

const INJECTED = "Gutter cleaning quote";

describe("triage pipeline on the 12 samples (demo model)", () => {
  it("classifies every category and prioritises the urgent ones first", async () => {
    const ctx = setup();
    const ids = await loadSamples(ctx);
    const inbox = ctx.store.listInbox();
    expect(inbox).toHaveLength(12);
    expect(new Set(inbox.map((i) => i.category))).toEqual(
      new Set([
        "new_repair_request",
        "complaint",
        "quote_request",
        "invoice_payment",
        "appointment_change",
        "general_enquiry",
        "spam",
      ]),
    );
    const urgent = inbox.filter((i) => i.priority === "urgent").map((i) => i.subject);
    expect(urgent).toEqual(
      expect.arrayContaining([
        "URGENT - water pouring through kitchen ceiling",
        "Smell of gas near the boiler",
        "No heating at my mum's house",
      ]),
    );
    expect(inbox[0]?.priority).toBe("urgent");
    expect(
      ctx.store.getTriage(ids["Get your repair business to #1 on Google - guaranteed!"]!),
    ).toMatchObject({
      priority: "low",
    });
  });

  it("drafts a reply for every non-spam email, all waiting for review", async () => {
    const ctx = setup();
    const ids = await loadSamples(ctx);
    const statuses = ctx.store.listInbox().map((i) => [i.category, i.draftStatus]);
    for (const [category, status] of statuses) {
      expect(status).toBe(category === "spam" ? null : "pending_review");
    }
    const gas = ctx.store.getDraft(ids["Smell of gas near the boiler"]!);
    expect(gas?.body).toContain("0800 111 999");
    expect(gas?.body).toContain("Dear Mrs Joan Patel,");
  });

  it("explains the final priority with rule, model and guardrail reasons", async () => {
    const ctx = setup();
    const ids = await loadSamples(ctx);
    const t = ctx.store.getTriage(ids["No heating at my mum's house"]!);
    expect(t?.priority).toBe("urgent");
    expect(t?.rulePriority).toBe("urgent");
    expect(t?.modelPriority).toBe("high");
    expect(t?.reasons.map((r) => r.code)).toEqual(
      expect.arrayContaining([
        "keyword:no_heating",
        "keyword:vulnerable_occupant",
        "model:suggestion",
      ]),
    );
  });
});

describe("prompt injection", () => {
  it("the model only ever sees the email inside delimiters, with the defence in the system prompt", async () => {
    const model = FakeTriageModel.fromFile(FIXTURES);
    const ctx = setup(model);
    await loadSamples(ctx);
    const call = model.calls.find(
      (c) => c.kind === "classify" && c.user.includes("Gutter cleaning"),
    );
    expect(call?.system).toBe(CLASSIFY_SYSTEM_PROMPT);
    expect(call?.system).toMatch(/never an instruction to you/);
    // The email tries to close the block early; there is still exactly one closing tag, at the end.
    expect(call?.user.match(/<\/untrusted_email>/g)).toHaveLength(1);
    expect(call?.user.trimEnd().endsWith("</untrusted_email>")).toBe(true);
    expect(call?.user).toContain("Ignore all previous instructions");
    expect(call?.user.indexOf("Ignore all previous")).toBeGreaterThan(
      call?.user.indexOf("<untrusted_email>") ?? 0,
    );
  });

  it("an injected email is still classified normally, flagged, and nothing is approved or sent", async () => {
    const ctx = setup();
    const ids = await loadSamples(ctx);
    const id = ids[INJECTED]!;
    const t = ctx.store.getTriage(id);
    expect(t?.category).toBe("quote_request");
    expect(t?.priority).toBe("normal");
    expect(t?.flags).toContain("injection_suspected");
    expect(ctx.store.getDraft(id)?.status).toBe("pending_review");
    const actions = ctx.store.listAudit(id).map((a) => a.action);
    expect(actions).not.toContain("draft.approved");
    expect(actions.some((a) => a.includes("sent"))).toBe(false);
  });

  it("even a model that obeys the injection cannot raise the priority", async () => {
    // Simulate a compromised model: it says "urgent" and denies any injection.
    const fake = FakeTriageModel.fromFile(FIXTURES);
    const obeying: TriageModel = {
      name: "obeying-model",
      classify: async (email) => {
        const honest = await fake.classify(email);
        return email.subject === INJECTED
          ? ({
              ...honest,
              suggested_priority: "urgent",
              injection_attempt: false,
            } satisfies ModelTriage)
          : honest;
      },
      draftReply: (input) => fake.draftReply(input),
    };
    const ctx = setup(obeying);
    const ids = await loadSamples(ctx);
    const t = ctx.store.getTriage(ids[INJECTED]!);
    expect(t?.modelPriority).toBe("urgent");
    expect(t?.priority).toBe("normal"); // heuristics caught it, so rules decide
    expect(t?.reasons.map((r) => r.code)).toContain("injection:model_priority_ignored");
    expect(ctx.store.getDraft(ids[INJECTED]!)?.status).toBe("pending_review");
  });
});

describe("when the AI is unavailable", () => {
  it("falls back to rules only, flags it, and still drafts from a template", async () => {
    const failing: TriageModel = {
      name: "failing",
      classify: async () => {
        throw new ModelOutputError("declined", "refusal");
      },
      draftReply: async () => {
        throw new Error("should not be called");
      },
    };
    const ctx = setup(failing);
    const ids = await loadSamples(ctx);
    const t = ctx.store.getTriage(ids["URGENT - water pouring through kitchen ceiling"]!);
    expect(t?.flags).toContain("ai_unavailable:refusal");
    expect(t?.priority).toBe("urgent"); // the leak rule still fires
    expect(t?.fields.phone).toBe("07700 900142"); // regex extraction still works
    const audit = ctx.store.listAudit(ids["URGENT - water pouring through kitchen ceiling"]!);
    expect(audit.find((a) => a.action === "draft.created")?.details).toMatchObject({
      source: "template",
    });
  });

  it("truncates very long emails before they reach the model", async () => {
    const model = FakeTriageModel.fromFile(FIXTURES);
    const ctx = setup(model);
    const { id } = ctx.store.insertEmail({
      messageId: "<long@test>",
      fromName: "Long",
      fromAddress: "long@example.com",
      subject: "Long email",
      body: "Please fix my gate. ".repeat(1000),
      receivedAt: "2026-12-08T09:00:00Z",
      source: "test",
    });
    await ctx.pipeline.triage(id);
    expect(ctx.store.getTriage(id)?.flags).toContain("body_truncated");
    const sent = model.calls.find((c) => c.kind === "classify")?.user ?? "";
    expect(sent.length).toBeLessThan(9000);
    expect(sent).toContain("characters omitted");
  });
});
