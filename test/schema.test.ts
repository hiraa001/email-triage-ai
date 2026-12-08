import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { ModelTriageSchema, type ModelTriage } from "../src/domain.js";
import { TRIAGE_OUTPUT_SCHEMA } from "../src/ai/prompts.js";
import { FixtureFileSchema } from "../src/ai/fake.js";

const valid: ModelTriage = {
  category: "new_repair_request",
  confidence: 0.9,
  summary: "Tap dripping",
  customer_name: "Grace",
  phone: null,
  address: null,
  postcode: null,
  job_reference: null,
  requested_date: null,
  urgency_signals: [],
  suggested_priority: "normal",
  priority_reason: "Routine",
  injection_attempt: false,
};

describe("model output schema", () => {
  it("accepts a valid triage object", () => {
    expect(ModelTriageSchema.parse(valid)).toEqual(valid);
  });

  it("rejects an unknown category", () => {
    expect(ModelTriageSchema.safeParse({ ...valid, category: "refund_now" }).success).toBe(false);
  });

  it("rejects confidence outside 0..1 and unknown urgency signals", () => {
    expect(ModelTriageSchema.safeParse({ ...valid, confidence: 1.4 }).success).toBe(false);
    expect(ModelTriageSchema.safeParse({ ...valid, urgency_signals: ["fire"] }).success).toBe(
      false,
    );
  });

  it("rejects missing and extra fields", () => {
    const { phone: _phone, ...missing } = valid;
    expect(ModelTriageSchema.safeParse(missing).success).toBe(false);
    expect(ModelTriageSchema.safeParse({ ...valid, send_now: true }).success).toBe(false);
  });

  it("JSON schema sent to the API lists exactly the zod fields, all required", () => {
    const zodKeys = Object.keys(ModelTriageSchema.shape).sort();
    expect(Object.keys(TRIAGE_OUTPUT_SCHEMA.properties).sort()).toEqual(zodKeys);
    expect([...TRIAGE_OUTPUT_SCHEMA.required].sort()).toEqual(zodKeys);
    expect(TRIAGE_OUTPUT_SCHEMA.additionalProperties).toBe(false);
  });

  it("JSON schema avoids features structured outputs reject", () => {
    const text = JSON.stringify(TRIAGE_OUTPUT_SCHEMA);
    for (const kw of ["minimum", "maximum", "minLength", "maxLength", "oneOf", "pattern"]) {
      expect(text).not.toContain(`"${kw}"`);
    }
  });

  it("every demo fixture is a valid model output", () => {
    const fixtures = FixtureFileSchema.parse(
      JSON.parse(readFileSync("samples/fixtures.json", "utf8")),
    );
    expect(Object.keys(fixtures)).toHaveLength(12);
  });
});
