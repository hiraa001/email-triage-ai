import { describe, expect, it } from "vitest";
import { applyRules, combinePriority, extractWithRules } from "../src/triage/rules.js";

describe("priority rules", () => {
  it("an active leak is urgent", () => {
    const r = applyRules("Water is pouring through the kitchen ceiling", "new_repair_request");
    expect(r.priority).toBe("urgent");
    expect(r.signals).toContain("water_leak");
    expect(r.reasons.map((x) => x.code)).toContain("keyword:water_leak");
  });

  it("a gas smell is urgent and is not mistaken for a water leak", () => {
    const r = applyRules("There is a gas leak, I can smell gas", "new_repair_request");
    expect(r.priority).toBe("urgent");
    expect(r.signals).toContain("gas_smell");
    expect(r.signals).not.toContain("water_leak");
  });

  it("no heating is high; with a vulnerable occupant it becomes urgent", () => {
    expect(applyRules("Our boiler is not working", "new_repair_request").priority).toBe("high");
    const r = applyRules(
      "No heating since yesterday. She is 84 and lives alone.",
      "new_repair_request",
    );
    expect(r.priority).toBe("urgent");
    expect(r.reasons.map((x) => x.code)).toContain("combo:vulnerable_plus_signal");
  });

  it("uses the category baseline when nothing else applies", () => {
    expect(applyRules("Please quote for a new fence", "quote_request").priority).toBe("normal");
    expect(applyRules("Do you work Saturdays?", "general_enquiry").priority).toBe("low");
    expect(applyRules("The engineer was rude", "complaint").priority).toBe("high");
  });

  it("spam never escalates, even with urgent words", () => {
    const r = applyRules("URGENT leak! Burst pipe deals, click here", "spam");
    expect(r.priority).toBe("low");
    expect(r.signals).toEqual([]);
  });
});

describe("combining rules with the model", () => {
  it("the model can raise priority to high", () => {
    const rule = applyRules("Tap dripping", "new_repair_request");
    const c = combinePriority(
      rule,
      { priority: "high", reason: "Customer has a baby" },
      "new_repair_request",
    );
    expect(c.priority).toBe("high");
    expect(c.reasons.at(-1)).toMatchObject({ source: "model", priority: "high" });
  });

  it("the model cannot lower what the rules decided", () => {
    const rule = applyRules("Burst pipe in the loft", "new_repair_request");
    const c = combinePriority(
      rule,
      { priority: "low", reason: "seems minor" },
      "new_repair_request",
    );
    expect(c.priority).toBe("urgent");
  });

  it("the model alone cannot make something urgent: capped at high and explained", () => {
    const rule = applyRules("Please call me back about my kitchen", "general_enquiry");
    const c = combinePriority(
      rule,
      { priority: "urgent", reason: "customer insists" },
      "general_enquiry",
    );
    expect(c.priority).toBe("high");
    expect(c.reasons.map((r) => r.code)).toContain("cap:model_urgent");
  });

  it("without a model result, the rules decide", () => {
    const rule = applyRules("Smell of gas near the boiler", "new_repair_request");
    expect(combinePriority(rule, null, "new_repair_request").priority).toBe("urgent");
  });
});

describe("regex extraction", () => {
  it("finds phone, postcode and job reference", () => {
    const f = extractWithRules("Call 07700 900142 re job-48213 at 14 Alder Grove, Leeds ls6 2qt");
    expect(f).toEqual({ phone: "07700 900142", postcode: "LS6 2QT", jobReference: "JOB-48213" });
  });
});
