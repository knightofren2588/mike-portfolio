// Step 876-A: the browser writes behind the Communication screen. Kept in THIS file, with its own allow-list, so actions.js (the three
// approval functions) and discoveryActions.js stay exactly as they were. It calls only these database functions and nothing else:
//   admin_open_send_window, admin_pause_sending            (a bounded sending window and the emergency pause)
//   admin_suppress_prospect                                (opt out / bounce: do-not-contact + suppression list + cancel pending messages)
//   admin_list_reply_review, admin_resolve_reply_review    (held replies)
//   admin_list_followup_candidates, admin_schedule_followup, admin_create_followup_draft   (a follow-up DRAFT, unapproved)
//   resolve_stale_send                                     (a send whose result is unknown, after you checked the Sent folder)
//   revoke_outreach_approval                               (take an approved message back to draft)
// No generic table write, no n8n, no SMTP. Nothing here approves a message or sends e-mail. Each function re-checks that you are the
// allowlisted admin. This file receives the database client as an argument (see communicationActionsLive.js) so tests need no network.

import { UUID_RE, validateWindow, validateSuppress, validateNote, followupDueAt, outcomeOf } from './utilities/communication.js';

export const ALLOWED_RPCS = Object.freeze([
  'admin_open_send_window',
  'admin_pause_sending',
  'admin_suppress_prospect',
  'admin_list_reply_review',
  'admin_resolve_reply_review',
  'admin_list_followup_candidates',
  'admin_schedule_followup',
  'admin_create_followup_draft',
  'resolve_stale_send',
  'revoke_outreach_approval'
]);

export class CommError extends Error {
  constructor(message, flags) {
    super(message);
    this.name = 'CommError';
    this.authExpired = !!(flags && flags.authExpired);
    this.stale = !!(flags && flags.stale);
  }
}

function friendly(error) {
  const code = String((error && error.code) || '');
  const message = String((error && error.message) || '');
  if ((error && error.status === 401) || code === 'PGRST301' || code === 'PGRST303' || /jwt/i.test(message)) return new CommError('Your session has expired. Please sign in again.', { authExpired: true });
  if (code === 'PGRST202' || (error && error.status === 404 && /function/i.test(message))) return new CommError('This action is not available yet: the Step 876 database migration (58) has not been applied.');
  if (code === '22P02') return new CommError('That id is not valid.');
  if (code === '42501') return new CommError(/not authorized/i.test(message) ? 'You are not authorized to do this.' : 'The database refused this action (permission denied).');
  if (code === 'P0001' || code === 'P0002') return new CommError(message, { stale: true });
  return new CommError('The database rejected the request (code ' + (code || 'unknown') + ').');
}

export function makeCommunicationActions(deps) {
  const rpc = deps.rpc, afterWrite = deps.afterWrite || (() => {});

  async function call(name, args, isWrite) {
    if (ALLOWED_RPCS.indexOf(name) === -1) throw new Error('Blocked: not an allowed database function.');
    let result;
    try { result = await rpc(name, args); }
    catch (e) { throw new CommError('Could not reach the server. Check your connection and try again. Nothing was confirmed.'); }
    if (result && result.error) throw friendly(result.error);
    if (isWrite) afterWrite();
    return result ? result.data : null;
  }
  const needId = (id, what) => {
    const v = String(id === null || id === undefined ? '' : id);
    if (!UUID_RE.test(v)) throw new CommError('That ' + (what || 'id') + ' is not valid.');
    return v;
  };
  const fail = (text) => { throw new CommError(text); };

  return {
    // ----- reads (no change) -----
    async listReplies(includeResolved) {
      const data = await call('admin_list_reply_review', { p_include_resolved: includeResolved === true }, false);
      if (!Array.isArray(data)) fail('The held-reply list came back in a shape this screen does not recognise.');
      return data;
    },
    async listFollowups() {
      const data = await call('admin_list_followup_candidates', {}, false);
      if (!Array.isArray(data)) fail('The follow-up list came back in a shape this screen does not recognise.');
      return data;
    },

    // ----- sending window -----
    async openWindow(input) {
      const check = validateWindow(input);
      if (!check.ok) fail(Object.values(check.errors)[0]);
      return outcomeOf(await call('admin_open_send_window', { p_messages: check.values.messages, p_minutes: check.values.minutes, p_scope: check.values.scope }, true));
    },
    /** Always allowed, no inputs: closes the window and sets the switch to off with cap 0. */
    async pause() { return outcomeOf(await call('admin_pause_sending', {}, true)); },

    // ----- suppression, held replies -----
    async suppress(prospectId, input) {
      const id = needId(prospectId, 'business id');
      const check = validateSuppress(input);
      if (!check.ok) fail(Object.values(check.errors)[0]);
      return outcomeOf(await call('admin_suppress_prospect', { p_prospect_id: id, p_reason: check.values.reason, p_note: check.values.note === '' ? null : check.values.note }, true));
    },
    async resolveReply(reviewId, action, note) {
      const id = needId(reviewId, 'review id');
      const n = validateNote(note);
      if (!n.ok) fail(n.error);
      if (['dismiss', 'mark_replied', 'suppress', 'release_hold'].indexOf(action) === -1) fail('That action is not recognised.');
      return outcomeOf(await call('admin_resolve_reply_review', { p_id: id, p_action: action, p_note: n.value === '' ? null : n.value }, true));
    },

    // ----- follow-ups -----
    /** days: whole days from today (0 = due now); null = put on hold. */
    async scheduleFollowup(prospectId, days, note, now) {
      const id = needId(prospectId, 'business id');
      const n = validateNote(note);
      if (!n.ok) fail(n.error);
      let dueAt = null;
      if (days !== null) { const d = followupDueAt(days, now); if (!d.ok) fail(d.error); dueAt = d.iso; }
      return outcomeOf(await call('admin_schedule_followup', { p_prospect_id: id, p_due_at: dueAt, p_note: n.value === '' ? null : n.value }, true));
    },
    async createFollowupDraft(prospectId, type, subject, body) {
      const id = needId(prospectId, 'business id');
      if (type !== 'followup_1' && type !== 'followup_2') fail('That follow-up type is not allowed.');
      const s = String(subject === null || subject === undefined ? '' : subject), b = String(body === null || body === undefined ? '' : body);
      if (s.trim().length < 5 || s.trim().length > 200) fail('The subject must be 5 to 200 characters.');
      if (b.trim().length < 50 || b.trim().length > 5000) fail('The message must be 50 to 5000 characters.');
      return outcomeOf(await call('admin_create_followup_draft', { p_prospect_id: id, p_message_type: type, p_subject: s.trim(), p_body: b }, true));
    },

    // ----- older Gate 9 functions, now reachable from the browser -----
    /** resolution: 'mark_sent' (you SAW it in the Sent folder) or 'mark_failed' (you are SURE it was not sent). */
    async resolveStale(messageId, resolution, providerMessageId) {
      const id = needId(messageId, 'message id');
      if (resolution !== 'mark_sent' && resolution !== 'mark_failed') fail('Choose what happened to the message.');
      const pid = String(providerMessageId === null || providerMessageId === undefined ? '' : providerMessageId).trim();
      if (pid.length > 300 || /[\u0000-\u001f\u007f]/.test(pid)) fail('The Message-ID is too long or has special characters.');
      return outcomeOf(await call('resolve_stale_send', { p_message_id: id, p_resolution: resolution, p_provider_message_id: resolution === 'mark_sent' && pid !== '' ? pid : null }, true));
    },
    async revokeApproval(messageId, reason) {
      const id = needId(messageId, 'message id');
      const n = validateNote(reason);
      if (!n.ok) fail(n.error);
      return outcomeOf(await call('revoke_outreach_approval', { message_id: id, reason: n.value === '' ? null : n.value }, true));
    }
  };
}
