// The browser writes added in Step 854: verify a discovered business, create its first draft, and mark it "not a fit".
//
// They are kept in THIS file, with their own allow-list, so that actions.js (the three approval functions) stays exactly as it was.
// It can call exactly five database functions (RPCs) and nothing else:
//   admin_verify_candidate, admin_draft_for_candidate (with the research run id), admin_dismiss_candidate,
//   admin_record_manual_contact (Step 865: record an e-mail you sent by hand; creates no message record, id or send-ledger entry)
//   admin_draft_from_deep_report (Step 877: a draft bound to one exact deep report and stage-1 run; see draftFromDeepReport)
// There is no generic "update a row" helper, no delete, no direct table write, no call to n8n, SMTP or any email service.
// Each database function re-checks that you are the allowlisted admin and re-applies the existing intake, duplicate, suppression,
// do-not-contact, identity and one-draft-per-prospect rules; the checks here and in the screen only give faster feedback.
// None of them approves, schedules or sends. A draft is created UNAPPROVED; approving stays in the Approval Queue.
//
// This file takes the database client as an argument (see discoveryActionsLive.js) so the tests can run it with no network.

import { UUID_RE, validateVerification, validateDraft, validateManualContact, outcomeOf, REASON_MAX } from './utilities/review.js';
import { validateTransfer } from './utilities/deepReport.js';

const RUN_RE = /^[0-9a-f]{64}$/;   // a research run is identified by its sha256

export const ALLOWED_RPCS = Object.freeze([
  'admin_verify_candidate',
  'admin_draft_for_candidate',
  'admin_dismiss_candidate',
  'admin_record_manual_contact',
  'admin_draft_from_deep_report'   // Step 877: a draft built from ONE exact deep report and ONE exact stage-1 run; the database re-checks both hashes and every rule
]);

export class ReviewError extends Error {
  constructor(message, flags) {
    super(message);
    this.name = 'ReviewError';
    this.authExpired = !!(flags && flags.authExpired);   // the session is gone: sign in again
    this.stale = !!(flags && flags.stale);               // the screen is out of date: refresh
  }
}

function friendly(error) {
  const code = String((error && error.code) || '');
  const message = String((error && error.message) || '');
  if ((error && error.status === 401) || code === 'PGRST301' || code === 'PGRST303' || /jwt/i.test(message)) {
    return new ReviewError('Your session has expired. Please sign in again.', { authExpired: true });
  }
  if (code === 'PGRST202' || (error && error.status === 404 && /function/i.test(message))) {
    return new ReviewError('This action is not available yet: the Step 854 database migration (55-browser-review) has not been applied.');
  }
  if (code === '22P02') return new ReviewError('That business id is not valid.');
  if (code === '42501') return new ReviewError(/not authorized/i.test(message) ? 'You are not authorized to do this.' : 'The database refused this action (permission denied).');
  if (code === 'P0001' || code === 'P0002') return new ReviewError(message, { stale: true });
  return new ReviewError('The database rejected the request (code ' + (code || 'unknown') + ').');
}

export function makeDiscoveryActions(deps) {
  const rpc = deps.rpc, afterWrite = deps.afterWrite || (() => {});

  async function call(name, args) {
    if (ALLOWED_RPCS.indexOf(name) === -1) throw new Error('Blocked: not an allowed database function.');
    let result;
    try { result = await rpc(name, args); }
    catch (e) { throw new ReviewError('Could not reach the server. Check your connection and try again. Nothing was confirmed.'); }
    if (result && result.error) throw friendly(result.error);
    afterWrite();   // force the next read to fetch fresh data
    return result ? result.data : null;
  }
  const needId = (id) => {
    const v = String(id === null || id === undefined ? '' : id);
    if (!UUID_RE.test(v)) throw new ReviewError('That business id is not valid.');
    return v;
  };

  return {
    /** Human verification = the existing intake, from a form. Returns the plain outcome (see utilities/review.js outcomeOf). */
    async verify(candidateId, input) {
      const id = needId(candidateId);
      const check = validateVerification(input);
      if (!check.ok) throw new ReviewError(Object.values(check.errors)[0]);
      const v = check.values;
      const data = await call('admin_verify_candidate', {
        p_candidate_id: id, p_contact_email: v.email, p_contact_source_url: v.sourceUrl, p_evidence_url: v.evidenceUrl, p_verified_facts: v.facts, p_attested: true
      });
      return outcomeOf('verify', data);
    },

    /**
     * Attach the stored research to the verified prospect and create ONE unapproved draft.
     * input.runSha256 = the research run that was on screen when the message was written. The database refuses the draft if the stored
     * research has changed since (a re-run), so a message is never built on a run the reviewer did not see.
     */
    async draft(candidateId, input) {
      const id = needId(candidateId);
      const check = validateDraft(input);
      if (!check.ok) throw new ReviewError(Object.values(check.errors)[0]);
      const run = String(input && input.runSha256 ? input.runSha256 : '').toLowerCase();
      if (!RUN_RE.test(run)) throw new ReviewError('This page does not know which research run it is showing. Refresh the page and try again. Nothing was saved.');
      const data = await call('admin_draft_for_candidate', { p_candidate_id: id, p_subject: check.values.subject, p_body: check.values.body, p_expected_run_sha256: run });
      return outcomeOf('draft', data);
    },

    /**
     * Step 877: create ONE unapproved draft from a deep report. The reviewer must have read THIS report revision (its hash) built on THIS stage-1 run (its hash):
     * the database refuses if either changed, if a newer revision exists, if the report does not recommend outreach, if the business has no published e-mail, or if the
     * business is not human-verified. It then calls the same draft function as above. Nothing is approved, scheduled or sent.
     */
    async draftFromDeepReport(candidateId, input) {
      const id = needId(candidateId);
      const t = validateTransfer(input);
      if (!t.ok) throw new ReviewError(Object.values(t.errors)[0]);
      const check = validateDraft(input);
      if (!check.ok) throw new ReviewError(Object.values(check.errors)[0]);
      const data = await call('admin_draft_from_deep_report', { p_candidate_id: id, p_report_id: String(input.reportId), p_report_sha256: String(input.reportSha256).toLowerCase(), p_run_sha256: String(input.runSha256).toLowerCase(), p_subject: check.values.subject, p_body: check.values.body });
      return outcomeOf('draft', data);
    },

    /** Record an e-mail that was sent BY HAND. Bookkeeping only: nothing is sent, delivery is not confirmed, no message id is created. todayIso = the owner's local 'YYYY-MM-DD'. */
    async recordManual(prospectId, input, todayIso) {
      const id = needId(prospectId);
      const check = validateManualContact(input, todayIso);
      if (!check.ok) throw new ReviewError(Object.values(check.errors)[0]);
      const v = check.values;
      const data = await call('admin_record_manual_contact', { p_prospect_id: id, p_kind: v.kind, p_contacted_on: v.date, p_note: v.note === '' ? null : v.note });
      return outcomeOf('manual', data);
    },

    /** "Not a fit" (or put it back with undo = true). */
    async dismiss(candidateId, reason, undo) {
      const id = needId(candidateId);
      const text = String(reason === null || reason === undefined ? '' : reason).trim();
      if (text.length > REASON_MAX) throw new ReviewError('The reason is too long (' + REASON_MAX + ' characters maximum).');
      const data = await call('admin_dismiss_candidate', { p_candidate_id: id, p_reason: text === '' ? null : text, p_undo: !!undo });
      return outcomeOf('dismiss', data);
    }
  };
}
