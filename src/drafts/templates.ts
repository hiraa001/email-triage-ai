import type { Category, ExtractedFields } from "../domain.js";

/**
 * Reply templates. The model adapts them to the email; demo mode fills them
 * in directly. Placeholders: {{greeting}}, {{reference_line}}, {{date}}, {{business}}.
 */
export const TEMPLATES: Record<Exclude<Category, "spam">, string> = {
  new_repair_request: `{{greeting}}

Thank you for reporting this. We have logged your repair{{reference_line}} and a member of our planning team will contact you to arrange a visit.

If anything gets worse before then, please reply to this email or call us.

Kind regards,
Customer Service Team
{{business}}`,

  complaint: `{{greeting}}

Thank you for telling us about this, and I am sorry for the trouble it has caused. Your complaint{{reference_line}} has been passed to our customer care manager, who will review what happened and contact you within two working days.

Kind regards,
Customer Service Team
{{business}}`,

  quote_request: `{{greeting}}

Thank you for your enquiry. To give you an accurate quote we will need to see the job, so a surveyor will contact you to arrange a convenient time. There is no charge for the visit.

Kind regards,
Customer Service Team
{{business}}`,

  invoice_payment: `{{greeting}}

Thank you for your email about your account{{reference_line}}. Our accounts team will check this and reply within two working days.

Kind regards,
Customer Service Team
{{business}}`,

  appointment_change: `{{greeting}}

Thank you for letting us know. We have noted your request to change your appointment{{reference_line}}{{date}}. We will confirm the new time by email once it is booked.

Kind regards,
Customer Service Team
{{business}}`,

  general_enquiry: `{{greeting}}

Thank you for getting in touch. A member of our team will reply to your question shortly.

Kind regards,
Customer Service Team
{{business}}`,
};

/** Safety wording that overrides the normal repair template. */
export const URGENT_TEMPLATES = {
  gas_smell: `{{greeting}}

Thank you for your email. If you can smell gas, please leave the property, do not use electrical switches or naked flames, and call the National Gas Emergency number on 0800 111 999 straight away.

We have logged this as an emergency{{reference_line}} and will call you as soon as possible.

Customer Service Team
{{business}}`,
  water_leak: `{{greeting}}

Thank you for letting us know. We have logged this as an emergency{{reference_line}} and an engineer will call you shortly to arrange an urgent visit.

In the meantime, if it is safe to do so, please turn off the water at the stop tap and keep away from any wet electrical fittings.

Customer Service Team
{{business}}`,
} as const;

export function chooseTemplate(category: Category, fields: ExtractedFields): string | null {
  if (category === "spam") return null;
  if (category === "new_repair_request" || category === "complaint") {
    if (fields.urgencySignals.includes("gas_smell")) return URGENT_TEMPLATES.gas_smell;
    if (fields.urgencySignals.includes("water_leak")) return URGENT_TEMPLATES.water_leak;
  }
  return TEMPLATES[category];
}

function firstName(name: string | null): string | null {
  if (!name) return null;
  const parts = name.trim().split(/\s+/);
  // "Mrs Patel" reads better than "Mrs".
  if (parts.length > 1 && /^(mr|mrs|ms|miss|dr|mx)\.?$/i.test(parts[0] ?? "")) return name.trim();
  return parts[0] ?? null;
}

export function fillTemplate(template: string, fields: ExtractedFields, business: string): string {
  const name = firstName(fields.customerName);
  return template
    .replaceAll("{{greeting}}", name ? `Dear ${name},` : "Hello,")
    .replaceAll(
      "{{reference_line}}",
      fields.jobReference ? ` (reference ${fields.jobReference})` : "",
    )
    .replaceAll("{{date}}", fields.requestedDate ? ` to ${fields.requestedDate}` : "")
    .replaceAll("{{business}}", business);
}
