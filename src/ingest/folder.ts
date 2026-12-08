import { readdir, readFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { simpleParser } from "mailparser";
import { z } from "zod";
import { IncomingEmailSchema, type IncomingEmail } from "../domain.js";
import type { EmailSource } from "./source.js";

/** The .json sample format: a simplified email, easy to write by hand. */
const JsonEmailSchema = z.object({
  messageId: z.string().optional(),
  from: z.object({ name: z.string().nullable().optional(), address: z.string() }),
  subject: z.string(),
  body: z.string(),
  receivedAt: z.string(),
});

export async function parseEml(raw: string | Buffer, source: string): Promise<IncomingEmail> {
  const mail = await simpleParser(raw);
  const from = mail.from?.value[0];
  const body = mail.text ?? (typeof mail.html === "string" ? stripHtml(mail.html) : "");
  return IncomingEmailSchema.parse({
    messageId: mail.messageId ?? `${source}@local`,
    fromName: from?.name || null,
    fromAddress: from?.address ?? "unknown@unknown",
    subject: mail.subject ?? "",
    body: body.trim(),
    receivedAt: (mail.date ?? new Date()).toISOString(),
    source,
  });
}

export function parseJsonEmail(raw: string, source: string): IncomingEmail {
  const data = JsonEmailSchema.parse(JSON.parse(raw));
  return IncomingEmailSchema.parse({
    messageId: data.messageId ?? `${source}@local`,
    fromName: data.from.name ?? null,
    fromAddress: data.from.address,
    subject: data.subject,
    body: data.body.trim(),
    receivedAt: new Date(data.receivedAt).toISOString(),
    source,
  });
}

function stripHtml(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

/** Reads every .eml and .json file in a folder. */
export class FolderSource implements EmailSource {
  readonly name: string;

  constructor(private readonly dir: string) {
    this.name = `folder:${dir}`;
  }

  async fetchNew(): Promise<IncomingEmail[]> {
    const files = (await readdir(this.dir))
      .filter((f) => [".eml", ".json"].includes(extname(f)))
      .sort();
    const emails: IncomingEmail[] = [];
    for (const file of files) {
      const raw = await readFile(join(this.dir, file), "utf8");
      const source = `file:${basename(file)}`;
      emails.push(
        extname(file) === ".eml" ? await parseEml(raw, source) : parseJsonEmail(raw, source),
      );
    }
    return emails;
  }
}
