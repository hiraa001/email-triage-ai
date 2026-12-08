import type { TriageStore } from "../storage/db.js";
import type { EmailSource } from "./source.js";

export interface IngestResult {
  added: number[];
  skipped: number;
}

/** Store new emails from a source. Duplicates (same Message-ID) are skipped. */
export async function ingestFrom(
  source: EmailSource,
  store: TriageStore,
  actor = "system",
): Promise<IngestResult> {
  const emails = await source.fetchNew();
  const added: number[] = [];
  let skipped = 0;
  for (const email of emails) {
    const { id, created } = store.insertEmail(email);
    if (created) {
      added.push(id);
      store.audit(actor, "email.ingested", id, { source: email.source });
    } else {
      skipped++;
    }
  }
  return { added, skipped };
}
