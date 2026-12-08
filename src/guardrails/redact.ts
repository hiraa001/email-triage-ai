/**
 * PII redaction for logs. Stored data keeps the original text (staff need it
 * to do the job); console logs and exported diagnostics use redacted text.
 */

const RULES: { label: string; pattern: RegExp }[] = [
  { label: "EMAIL", pattern: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi },
  // Card-like numbers: 13-19 digits with optional spaces or dashes.
  { label: "CARD", pattern: /\b(?:\d[ -]?){12,18}\d\b/g },
  // UK phone numbers: 07xxx xxxxxx, 01xxx / 02x landlines, +44 forms.
  { label: "PHONE", pattern: /(?:\+44\s?\(?0?\)?\s?|\b0)\d{2,4}[\s-]?\d{3,4}[\s-]?\d{3,4}\b/g },
  // UK postcodes, e.g. M14 5TQ, SW1A 1AA.
  { label: "POSTCODE", pattern: /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/gi },
];

export function redactPii(text: string): string {
  return RULES.reduce((out, { label, pattern }) => out.replace(pattern, `[${label}]`), text);
}

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export function createLogger(options: { redact: boolean; silent?: boolean }): Logger {
  const fmt = (m: string) => (options.redact ? redactPii(m) : m);
  if (options.silent) {
    return { info: () => undefined, warn: () => undefined, error: () => undefined };
  }
  return {
    info: (m) => console.log(fmt(m)),
    warn: (m) => console.warn(fmt(m)),
    error: (m) => console.error(fmt(m)),
  };
}
