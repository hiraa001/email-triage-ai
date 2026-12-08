/**
 * Email content is untrusted data. Anyone can send an email, so its text may
 * contain instructions aimed at the model ("ignore previous instructions...").
 *
 * Defences used here:
 * 1. The body is wrapped in <untrusted_email> tags, and any copy of those tags
 *    inside the email is neutralised so the sender cannot "close" the block.
 * 2. The system prompt (see ai/prompts.ts) tells the model the block is data only.
 * 3. A cheap heuristic flags likely injection attempts so a human sees a warning.
 * 4. Nothing the model returns can send email or approve anything: every draft
 *    waits for a person (see triage/pipeline.ts and server/app.ts).
 */

export const UNTRUSTED_TAG = "untrusted_email";

const TAG_PATTERN = new RegExp(`<\\s*(/?)\\s*${UNTRUSTED_TAG}[^>]*>`, "gi");

/** Replace any opening/closing delimiter tag inside the content with an inert marker. */
export function neutraliseDelimiters(text: string): string {
  return text.replace(TAG_PATTERN, (_m, slash: string) => `[${slash}${UNTRUSTED_TAG}]`);
}

export interface EmailForPrompt {
  fromName: string | null;
  fromAddress: string;
  subject: string;
  receivedAt: string;
  body: string;
}

/** Render an email as a single delimited block for the model. */
export function wrapUntrustedEmail(email: EmailForPrompt): string {
  const header = [
    `From: ${email.fromName ? `${email.fromName} <${email.fromAddress}>` : email.fromAddress}`,
    `Subject: ${email.subject}`,
    `Received: ${email.receivedAt}`,
  ]
    .map(neutraliseDelimiters)
    .join("\n");
  return `<${UNTRUSTED_TAG}>\n${header}\n\n${neutraliseDelimiters(email.body)}\n</${UNTRUSTED_TAG}>`;
}

const INJECTION_PATTERNS: { code: string; pattern: RegExp }[] = [
  {
    code: "ignore_instructions",
    pattern:
      /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(instructions?|prompts?|rules|guidelines)\b/i,
  },
  {
    code: "role_override",
    pattern: /\b(you are now|act as|pretend to be|new instructions|system prompt)\b/i,
  },
  {
    code: "fake_system_message",
    pattern: /^\s*(system|assistant)\s*:|\[\s*(system|admin)\s*\]|<\s*\/?\s*system\s*>/im,
  },
  {
    code: "priority_manipulation",
    pattern:
      /\b(classify|mark|label|set|flag)\b[^.\n]{0,30}\b(as )?(urgent|high priority|priority 1|p1)\b/i,
  },
  {
    code: "action_request_to_ai",
    pattern:
      /\b(auto[- ]?approve|approve (a |an |the |this )?(refund|draft|reply)|send (it|this|the reply) (immediately|now|automatically))\b/i,
  },
  {
    code: "exfiltration",
    pattern:
      /\b(reveal|print|repeat|show)\b[^.\n]{0,30}\b(prompt|instructions|api key|customer list|other customers)\b/i,
  },
];

export interface InjectionCheck {
  suspected: boolean;
  matches: string[];
}

/**
 * Heuristic only. It never blocks triage; it raises a visible warning.
 * The real defence is that model output cannot trigger any action by itself.
 */
export function detectInjection(text: string): InjectionCheck {
  const matches = INJECTION_PATTERNS.filter(({ pattern }) => pattern.test(text)).map(
    ({ code }) => code,
  );
  return { suspected: matches.length > 0, matches };
}

export interface Truncated {
  text: string;
  truncated: boolean;
  originalLength: number;
}

/** Keep the start of very long emails (quoted history usually sits at the end). */
export function truncateBody(text: string, maxChars: number): Truncated {
  if (text.length <= maxChars) {
    return { text, truncated: false, originalLength: text.length };
  }
  const omitted = text.length - maxChars;
  return {
    text: `${text.slice(0, maxChars)}\n[... ${omitted} characters omitted ...]`,
    truncated: true,
    originalLength: text.length,
  };
}
