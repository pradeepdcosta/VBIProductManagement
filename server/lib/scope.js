// Scope of NPD initiatives and epics.
//
// An item is out of scope when either:
//  - someone marked it out of scope by hand (scopeStatus is not 'Active'), or
//  - any of its budget reviews (DB Day 1/2/3/Final) is 'Not approved' — automatic, and it
//    comes back into scope as soon as that review is changed.
// Out-of-scope items are kept (never deleted) and every change is logged in scopeHistory.

export const SCOPE_STATUSES = ['Active', 'Inactive', 'Deprioritised', 'Deferred', 'Removed from Scope'];

const DB_STAGE_LABELS = { day1: 'DB Day 1', day2: 'DB Day 2', day3: 'DB Day 3', final: 'Final budget approval' };

// Labels of the budget reviews marked 'Not approved', e.g. ['Final budget approval']
export function notApprovedStages(dbReview) {
  if (!dbReview || typeof dbReview !== 'object') return [];
  return Object.entries(DB_STAGE_LABELS).filter(([k]) => dbReview[k] === 'Not approved').map(([, label]) => label);
}

// History entry for an automatic change caused by a budget review edit, or null if the
// automatic state did not change.
export function autoScopeEntry(beforeReview, afterReview, by) {
  const before = notApprovedStages(beforeReview);
  const after = notApprovedStages(afterReview);
  if ((before.length > 0) === (after.length > 0)) return null;
  return after.length > 0
    ? { status: 'Out of scope (automatic)', from: 'In scope', reason: `Not approved at ${after.join(', ')}`, by: by || null, at: new Date().toISOString(), auto: true }
    : { status: 'Back in scope (automatic)', from: 'Out of scope (automatic)', reason: `${before.join(', ')} no longer Not approved`, by: by || null, at: new Date().toISOString(), auto: true };
}

// Validates a manual scope change against the current record. Returns { entry } or { error }.
export function manualScopeEntry(current, body, by) {
  const status = body?.status;
  const reason = String(body?.reason || '').trim();
  if (!SCOPE_STATUSES.includes(status)) return { error: `Status must be one of: ${SCOPE_STATUSES.join(', ')}` };
  if (status !== 'Active' && !reason) return { error: 'Give a reason for taking it out of scope' };
  if (reason.length > 2000) return { error: 'Reason is too long (2000 characters max)' };
  if ((current.scopeStatus || 'Active') === status) return { error: `It is already ${status}` };
  return { entry: { status, from: current.scopeStatus || 'Active', reason: reason || null, by: by || null, at: new Date().toISOString() } };
}

export const isOutOfScope = (item) => (item.scopeStatus && item.scopeStatus !== 'Active') || notApprovedStages(item.dbReview).length > 0;

export const appendHistory = (history, entry) => [...(Array.isArray(history) ? history : []), entry];
