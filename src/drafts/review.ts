import type { DraftRecord, TriageStore } from "../storage/db.js";

/**
 * Human-in-the-loop review. A draft moves pending_review -> approved or
 * pending_review -> rejected, and only a person (an API call with a reviewer
 * name) can move it. Approving marks the reply as ready; this app has no code
 * path that sends email.
 */

export class DraftStateError extends Error {}
export class DraftNotFoundError extends Error {}

const MAX_DRAFT_CHARS = 5000;

function requirePending(store: TriageStore, emailId: number): DraftRecord {
  const draft = store.getDraft(emailId);
  if (!draft) throw new DraftNotFoundError(`No draft for email ${emailId}`);
  if (draft.status !== "pending_review") {
    throw new DraftStateError(`Draft is already ${draft.status}`);
  }
  return draft;
}

function cleanBody(body: string): string {
  const trimmed = body.trim();
  if (!trimmed) throw new DraftStateError("Draft body cannot be empty");
  if (trimmed.length > MAX_DRAFT_CHARS) {
    throw new DraftStateError(`Draft body is longer than ${MAX_DRAFT_CHARS} characters`);
  }
  return trimmed;
}

export function editDraft(
  store: TriageStore,
  emailId: number,
  body: string,
  reviewer: string,
): DraftRecord {
  const draft = requirePending(store, emailId);
  const next = cleanBody(body);
  store.updateDraft(emailId, { body: next, reviewer });
  store.audit(reviewer, "draft.edited", emailId, {
    previousLength: draft.body.length,
    newLength: next.length,
  });
  return store.getDraft(emailId) as DraftRecord;
}

export function approveDraft(
  store: TriageStore,
  emailId: number,
  reviewer: string,
  body?: string,
): DraftRecord {
  const draft = requirePending(store, emailId);
  const finalBody = body === undefined ? draft.body : cleanBody(body);
  store.updateDraft(emailId, { body: finalBody, status: "approved", reviewer, reviewNote: null });
  store.audit(reviewer, "draft.approved", emailId, {
    editedByReviewer: finalBody !== draft.originalBody,
  });
  return store.getDraft(emailId) as DraftRecord;
}

export function rejectDraft(
  store: TriageStore,
  emailId: number,
  reviewer: string,
  note?: string,
): DraftRecord {
  requirePending(store, emailId);
  store.updateDraft(emailId, { status: "rejected", reviewer, reviewNote: note?.trim() || null });
  store.audit(reviewer, "draft.rejected", emailId, { note: note?.trim() || null });
  return store.getDraft(emailId) as DraftRecord;
}
