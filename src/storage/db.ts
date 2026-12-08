import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type {
  Category,
  DraftStatus,
  ExtractedFields,
  IncomingEmail,
  Priority,
  PriorityReason,
  TriageResult,
} from "../domain.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS emails (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id   TEXT NOT NULL UNIQUE,
  from_name    TEXT,
  from_address TEXT NOT NULL,
  subject      TEXT NOT NULL,
  body         TEXT NOT NULL,
  received_at  TEXT NOT NULL,
  source       TEXT NOT NULL,
  ingested_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS triage (
  email_id       INTEGER PRIMARY KEY REFERENCES emails(id) ON DELETE CASCADE,
  category       TEXT NOT NULL,
  confidence     REAL NOT NULL,
  summary        TEXT NOT NULL,
  priority       TEXT NOT NULL,
  rule_priority  TEXT NOT NULL,
  model_priority TEXT,
  fields_json    TEXT NOT NULL,
  reasons_json   TEXT NOT NULL,
  flags_json     TEXT NOT NULL,
  model          TEXT NOT NULL,
  triaged_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- One current draft per email. Approving never sends anything.
CREATE TABLE IF NOT EXISTS drafts (
  email_id      INTEGER PRIMARY KEY REFERENCES emails(id) ON DELETE CASCADE,
  body          TEXT NOT NULL,
  original_body TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('pending_review', 'approved', 'rejected')),
  reviewer      TEXT,
  review_note   TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS audit_log (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  actor        TEXT NOT NULL,
  action       TEXT NOT NULL,
  email_id     INTEGER REFERENCES emails(id) ON DELETE CASCADE,
  details_json TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_audit_email ON audit_log(email_id);
`;

export interface EmailRecord extends IncomingEmail {
  id: number;
  ingestedAt: string;
}

export interface DraftRecord {
  body: string;
  originalBody: string;
  status: DraftStatus;
  reviewer: string | null;
  reviewNote: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StoredTriage extends TriageResult {
  triagedAt: string;
}

export interface InboxItem {
  id: number;
  fromName: string | null;
  fromAddress: string;
  subject: string;
  receivedAt: string;
  category: Category | null;
  priority: Priority | null;
  summary: string | null;
  flags: string[];
  draftStatus: DraftStatus | null;
}

export interface EmailDetail {
  email: EmailRecord;
  triage: StoredTriage | null;
  draft: DraftRecord | null;
}

export interface InboxFilter {
  category?: string;
  priority?: string;
  status?: string; // a DraftStatus, "no_draft" or "untriaged"
  q?: string;
}

export interface AuditEntry {
  id: number;
  at: string;
  actor: string;
  action: string;
  emailId: number | null;
  details: Record<string, unknown>;
}

interface EmailRow {
  id: number;
  message_id: string;
  from_name: string | null;
  from_address: string;
  subject: string;
  body: string;
  received_at: string;
  source: string;
  ingested_at: string;
}

interface TriageRow {
  category: Category;
  confidence: number;
  summary: string;
  priority: Priority;
  rule_priority: Priority;
  model_priority: Priority | null;
  fields_json: string;
  reasons_json: string;
  flags_json: string;
  model: string;
  triaged_at: string;
}

interface DraftRow {
  body: string;
  original_body: string;
  status: DraftStatus;
  reviewer: string | null;
  review_note: string | null;
  created_at: string;
  updated_at: string;
}

const PRIORITY_ORDER = `CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 WHEN 'low' THEN 3 ELSE 4 END`;

export class TriageStore {
  readonly db: Database.Database;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.db.exec(SCHEMA);
  }

  close(): void {
    this.db.close();
  }

  /** Insert an email once. Re-ingesting the same Message-ID returns the existing row. */
  insertEmail(email: IncomingEmail): { id: number; created: boolean } {
    const result = this.db
      .prepare(
        `INSERT OR IGNORE INTO emails (message_id, from_name, from_address, subject, body, received_at, source)
         VALUES (@messageId, @fromName, @fromAddress, @subject, @body, @receivedAt, @source)`,
      )
      .run(email);
    if (result.changes > 0) return { id: Number(result.lastInsertRowid), created: true };
    const row = this.db
      .prepare(`SELECT id FROM emails WHERE message_id = ?`)
      .get(email.messageId) as { id: number };
    return { id: row.id, created: false };
  }

  getEmail(id: number): EmailRecord | null {
    const row = this.db.prepare(`SELECT * FROM emails WHERE id = ?`).get(id) as
      EmailRow | undefined;
    return row ? toEmail(row) : null;
  }

  saveTriage(emailId: number, t: TriageResult): void {
    this.db
      .prepare(
        `INSERT INTO triage (email_id, category, confidence, summary, priority, rule_priority, model_priority,
                             fields_json, reasons_json, flags_json, model, triaged_at)
         VALUES (@emailId, @category, @confidence, @summary, @priority, @rulePriority, @modelPriority,
                 @fields, @reasons, @flags, @model, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
         ON CONFLICT(email_id) DO UPDATE SET
           category = excluded.category, confidence = excluded.confidence, summary = excluded.summary,
           priority = excluded.priority, rule_priority = excluded.rule_priority,
           model_priority = excluded.model_priority, fields_json = excluded.fields_json,
           reasons_json = excluded.reasons_json, flags_json = excluded.flags_json,
           model = excluded.model, triaged_at = excluded.triaged_at`,
      )
      .run({
        emailId,
        category: t.category,
        confidence: t.confidence,
        summary: t.summary,
        priority: t.priority,
        rulePriority: t.rulePriority,
        modelPriority: t.modelPriority,
        fields: JSON.stringify(t.fields),
        reasons: JSON.stringify(t.reasons),
        flags: JSON.stringify(t.flags),
        model: t.model,
      });
  }

  getTriage(emailId: number): StoredTriage | null {
    const row = this.db.prepare(`SELECT * FROM triage WHERE email_id = ?`).get(emailId) as
      TriageRow | undefined;
    if (!row) return null;
    return {
      category: row.category,
      confidence: row.confidence,
      summary: row.summary,
      priority: row.priority,
      rulePriority: row.rule_priority,
      modelPriority: row.model_priority,
      fields: JSON.parse(row.fields_json) as ExtractedFields,
      reasons: JSON.parse(row.reasons_json) as PriorityReason[],
      flags: JSON.parse(row.flags_json) as string[],
      model: row.model,
      triagedAt: row.triaged_at,
    };
  }

  /** Store a fresh draft awaiting review (replaces any earlier draft). */
  saveDraft(emailId: number, body: string): void {
    this.db
      .prepare(
        `INSERT INTO drafts (email_id, body, original_body, status)
         VALUES (?, ?, ?, 'pending_review')
         ON CONFLICT(email_id) DO UPDATE SET
           body = excluded.body, original_body = excluded.original_body, status = 'pending_review',
           reviewer = NULL, review_note = NULL,
           created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
      )
      .run(emailId, body, body);
  }

  updateDraft(
    emailId: number,
    changes: { body?: string; status?: DraftStatus; reviewer?: string; reviewNote?: string | null },
  ): void {
    const current = this.getDraft(emailId);
    if (!current) throw new Error(`No draft for email ${emailId}`);
    this.db
      .prepare(
        `UPDATE drafts SET body = ?, status = ?, reviewer = ?, review_note = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE email_id = ?`,
      )
      .run(
        changes.body ?? current.body,
        changes.status ?? current.status,
        changes.reviewer ?? current.reviewer,
        changes.reviewNote === undefined ? current.reviewNote : changes.reviewNote,
        emailId,
      );
  }

  getDraft(emailId: number): DraftRecord | null {
    const row = this.db.prepare(`SELECT * FROM drafts WHERE email_id = ?`).get(emailId) as
      DraftRow | undefined;
    if (!row) return null;
    return {
      body: row.body,
      originalBody: row.original_body,
      status: row.status,
      reviewer: row.reviewer,
      reviewNote: row.review_note,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  getDetail(id: number): EmailDetail | null {
    const email = this.getEmail(id);
    if (!email) return null;
    return { email, triage: this.getTriage(id), draft: this.getDraft(id) };
  }

  /** Inbox list, most urgent first, then newest. */
  listInbox(filter: InboxFilter = {}): InboxItem[] {
    const where: string[] = [];
    const params: Record<string, string> = {};
    if (filter.category) {
      where.push("t.category = @category");
      params.category = filter.category;
    }
    if (filter.priority) {
      where.push("t.priority = @priority");
      params.priority = filter.priority;
    }
    if (filter.status === "untriaged") where.push("t.email_id IS NULL");
    else if (filter.status === "no_draft")
      where.push("t.email_id IS NOT NULL AND d.email_id IS NULL");
    else if (filter.status) {
      where.push("d.status = @status");
      params.status = filter.status;
    }
    if (filter.q) {
      where.push(
        "(e.subject LIKE @q OR e.from_address LIKE @q OR IFNULL(e.from_name, '') LIKE @q OR IFNULL(t.summary, '') LIKE @q)",
      );
      params.q = `%${filter.q}%`;
    }
    const rows = this.db
      .prepare(
        `SELECT e.id, e.from_name, e.from_address, e.subject, e.received_at,
                t.category, t.priority, t.summary, t.flags_json, d.status AS draft_status
         FROM emails e
         LEFT JOIN triage t ON t.email_id = e.id
         LEFT JOIN drafts d ON d.email_id = e.id
         ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
         ORDER BY ${PRIORITY_ORDER}, e.received_at DESC`,
      )
      .all(params) as {
      id: number;
      from_name: string | null;
      from_address: string;
      subject: string;
      received_at: string;
      category: Category | null;
      priority: Priority | null;
      summary: string | null;
      flags_json: string | null;
      draft_status: DraftStatus | null;
    }[];
    return rows.map((r) => ({
      id: r.id,
      fromName: r.from_name,
      fromAddress: r.from_address,
      subject: r.subject,
      receivedAt: r.received_at,
      category: r.category,
      priority: r.priority,
      summary: r.summary,
      flags: r.flags_json ? (JSON.parse(r.flags_json) as string[]) : [],
      draftStatus: r.draft_status,
    }));
  }

  listUntriagedIds(): number[] {
    return (
      this.db
        .prepare(
          `SELECT e.id FROM emails e LEFT JOIN triage t ON t.email_id = e.id WHERE t.email_id IS NULL ORDER BY e.id`,
        )
        .all() as { id: number }[]
    ).map((r) => r.id);
  }

  audit(
    actor: string,
    action: string,
    emailId: number | null,
    details: Record<string, unknown> = {},
  ): void {
    this.db
      .prepare(`INSERT INTO audit_log (actor, action, email_id, details_json) VALUES (?, ?, ?, ?)`)
      .run(actor, action, emailId, JSON.stringify(details));
  }

  listAudit(emailId?: number, limit = 200): AuditEntry[] {
    const rows = (
      emailId === undefined
        ? this.db.prepare(`SELECT * FROM audit_log ORDER BY id DESC LIMIT ?`).all(limit)
        : this.db
            .prepare(`SELECT * FROM audit_log WHERE email_id = ? ORDER BY id DESC LIMIT ?`)
            .all(emailId, limit)
    ) as {
      id: number;
      at: string;
      actor: string;
      action: string;
      email_id: number | null;
      details_json: string;
    }[];
    return rows.map((r) => ({
      id: r.id,
      at: r.at,
      actor: r.actor,
      action: r.action,
      emailId: r.email_id,
      details: JSON.parse(r.details_json) as Record<string, unknown>,
    }));
  }

  stats(): {
    total: number;
    byPriority: Record<string, number>;
    pendingReview: number;
    flagged: number;
  } {
    const total = (this.db.prepare(`SELECT COUNT(*) AS n FROM emails`).get() as { n: number }).n;
    const byPriority = Object.fromEntries(
      (
        this.db.prepare(`SELECT priority, COUNT(*) AS n FROM triage GROUP BY priority`).all() as {
          priority: string;
          n: number;
        }[]
      ).map((r) => [r.priority, r.n]),
    );
    const pendingReview = (
      this.db.prepare(`SELECT COUNT(*) AS n FROM drafts WHERE status = 'pending_review'`).get() as {
        n: number;
      }
    ).n;
    const flagged = (
      this.db
        .prepare(`SELECT COUNT(*) AS n FROM triage WHERE flags_json LIKE '%injection_suspected%'`)
        .get() as {
        n: number;
      }
    ).n;
    return { total, byPriority, pendingReview, flagged };
  }
}

function toEmail(row: EmailRow): EmailRecord {
  return {
    id: row.id,
    messageId: row.message_id,
    fromName: row.from_name,
    fromAddress: row.from_address,
    subject: row.subject,
    body: row.body,
    receivedAt: row.received_at,
    source: row.source,
    ingestedAt: row.ingested_at,
  };
}
