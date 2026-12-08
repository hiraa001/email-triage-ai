import {
  maxPriority,
  priorityRank,
  type Category,
  type ExtractedFields,
  type Priority,
  type PriorityReason,
  type UrgencySignal,
} from "../domain.js";

/**
 * Deterministic triage rules. They are cheap, testable and explainable, and
 * they set a floor that the model cannot lower. The model's suggestion can
 * raise priority, but only rules can make something "urgent" (see combine()).
 */

interface KeywordRule {
  signal: UrgencySignal;
  priority: Priority;
  pattern: RegExp;
  detail: string;
}

export const KEYWORD_RULES: KeywordRule[] = [
  {
    signal: "gas_smell",
    priority: "urgent",
    pattern: /\b(smell(s|ing)? (of )?gas|gas (smell|leak)|carbon monoxide|co alarm)\b/i,
    detail: "Possible gas leak or carbon monoxide: safety risk",
  },
  {
    signal: "electrical_hazard",
    priority: "urgent",
    pattern:
      /\b(sparks?|sparking|burning smell|exposed wires?|electric(al)? shock|socket (is )?(hot|melting|smoking))\b/i,
    detail: "Electrical hazard mentioned",
  },
  {
    signal: "water_leak",
    priority: "urgent",
    pattern:
      /(?<!gas )\b(leak(ing|s)?|burst pipe|flood(ed|ing)?|water (is )?(pouring|coming|dripping) (through|in|from)|ceiling (is )?(bulging|collapsing))\b/i,
    detail: "Active water leak: risk of property damage",
  },
  {
    signal: "structural_damage",
    priority: "urgent",
    pattern: /\b(ceiling (has )?(collapsed|fallen)|wall (is )?cracking badly|subsidence)\b/i,
    detail: "Possible structural damage",
  },
  {
    signal: "no_heating",
    priority: "high",
    pattern:
      /\b(no heating|heating (is )?(not working|broken|off)|boiler (is )?(not working|broken|down))\b/i,
    detail: "No heating",
  },
  {
    signal: "no_hot_water",
    priority: "high",
    pattern: /\bno hot water\b/i,
    detail: "No hot water",
  },
  {
    signal: "security_risk",
    priority: "high",
    pattern: /\b(can'?t lock|won'?t lock|broken (front |back )?door|smashed window|break-?in)\b/i,
    detail: "Home cannot be secured",
  },
  {
    signal: "vulnerable_occupant",
    priority: "high",
    pattern:
      /\b(elderly|pensioner|disabled|newborn|baby|pregnant|wheelchair|(is|am) (very )?(ill|unwell)|medical condition|lives alone|(?:aged|is) [7-9]\d(?!\s*(?:minutes|mins|pounds|%)))\b/i,
    detail: "Vulnerable person in the home",
  },
];

/** Starting priority for each category before any signals are considered. */
export const CATEGORY_BASELINE: Record<Category, Priority> = {
  new_repair_request: "normal",
  complaint: "high",
  quote_request: "normal",
  invoice_payment: "normal",
  appointment_change: "normal",
  general_enquiry: "low",
  spam: "low",
};

/** Hours within which a first response is promised, by final priority. */
export const RESPONSE_SLA_HOURS: Record<Priority, number> = {
  urgent: 1,
  high: 4,
  normal: 24,
  low: 72,
};

export interface RuleOutcome {
  priority: Priority;
  signals: UrgencySignal[];
  reasons: PriorityReason[];
}

export function applyRules(text: string, category: Category): RuleOutcome {
  const baseline = CATEGORY_BASELINE[category];
  const reasons: PriorityReason[] = [
    {
      source: "rule",
      code: `baseline:${category}`,
      detail: `Baseline for this category`,
      priority: baseline,
    },
  ];

  // Spam never escalates, even if it mentions leaks or heating.
  if (category === "spam") {
    return { priority: "low", signals: [], reasons };
  }

  const signals: UrgencySignal[] = [];
  let priority = baseline;
  for (const rule of KEYWORD_RULES) {
    const match = rule.pattern.exec(text);
    if (!match) continue;
    signals.push(rule.signal);
    priority = maxPriority(priority, rule.priority);
    reasons.push({
      source: "rule",
      code: `keyword:${rule.signal}`,
      detail: `${rule.detail} ("${match[0]}")`,
      priority: rule.priority,
    });
  }

  // A vulnerable occupant together with any other signal is urgent.
  if (signals.includes("vulnerable_occupant") && signals.length > 1 && priority !== "urgent") {
    priority = "urgent";
    reasons.push({
      source: "rule",
      code: "combo:vulnerable_plus_signal",
      detail: "Vulnerable person and another urgency signal together",
      priority: "urgent",
    });
  }

  return { priority, signals, reasons };
}

export interface CombinedPriority {
  priority: Priority;
  reasons: PriorityReason[];
}

/**
 * Final priority = the higher of the rules and the model, with two limits:
 * - the model can never lower what the rules decided;
 * - the model alone can raise priority to "high" at most. "urgent" needs a
 *   deterministic rule, so a persuasive (or manipulated) email cannot jump
 *   the queue just by asking.
 */
export function combinePriority(
  rule: RuleOutcome,
  model: { priority: Priority; reason: string } | null,
  category: Category,
): CombinedPriority {
  const reasons = [...rule.reasons];
  if (!model) return { priority: rule.priority, reasons };

  if (category === "spam") {
    reasons.push({
      source: "model",
      code: "model:ignored_for_spam",
      detail: "Spam is always low priority",
      priority: "low",
    });
    return { priority: "low", reasons };
  }

  let modelPriority = model.priority;
  if (modelPriority === "urgent" && rule.priority !== "urgent") {
    modelPriority = "high";
    reasons.push({
      source: "guardrail",
      code: "cap:model_urgent",
      detail: "Model suggested urgent without a rule-based safety signal; capped at high",
      priority: "high",
    });
  }

  reasons.push({
    source: "model",
    code: "model:suggestion",
    detail: model.reason || "Model suggestion",
    priority: modelPriority,
  });

  const priority =
    priorityRank(modelPriority) > priorityRank(rule.priority) ? modelPriority : rule.priority;
  return { priority, reasons };
}

const PHONE = /(?:\+44\s?\(?0?\)?\s?|\b0)\d{2,4}[\s-]?\d{3,4}[\s-]?\d{3,4}\b/;
const POSTCODE = /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i;
const JOB_REF = /\b(?:JOB|INV|QTE|REF)[-\s]?\d{3,8}\b/i;

/** Regex extraction used to fill gaps the model left empty (and in demo mode). */
export function extractWithRules(text: string): Partial<ExtractedFields> {
  return {
    phone: PHONE.exec(text)?.[0]?.trim() ?? null,
    postcode: POSTCODE.exec(text)?.[0]?.toUpperCase() ?? null,
    jobReference: JOB_REF.exec(text)?.[0]?.toUpperCase().replace(/\s/, "-") ?? null,
  };
}
