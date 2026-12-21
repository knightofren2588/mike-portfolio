// Step 876-A: pure helpers for the Communication screen (sending window + pause, suppression, held replies, follow-ups).
// No DOM, no network. Every rule here only gives FAST FEEDBACK: the database functions (migration 58) re-check everything and stay the authority.

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
export const NOTE_MAX = 300;
export const WINDOW = Object.freeze({ messagesMin: 1, messagesMax: 10, minutesMin: 5, minutesMax: 240, minutesDefault: 30 });
// 'normal' lets any approved message go. 'acceptance' (supervised testing) lets ONLY the two designated test businesses go: the database enforces it.
export const WINDOW_SCOPES = Object.freeze(['normal', 'acceptance']);
export const FOLLOWUP_DAYS_MAX = 90;

export const SUPPRESS_REASONS = Object.freeze([
  { value: 'hard_bounce', label: 'The e-mail bounced (address does not work)' },
  { value: 'opt_out', label: 'They asked to stop (STOP / unsubscribe)' },
  { value: 'requested_no_contact', label: 'They asked me not to contact them (any other way)' },
  { value: 'other', label: 'Another reason (write it in the note)' }
]);

export const REPLY_ACTIONS = Object.freeze({
  dismiss: 'Dismiss (not about outreach)',
  mark_replied: 'It is a real reply: mark as replied',
  suppress: 'It is a STOP: suppress this contact',
  release_hold: 'Not an opt-out: release the hold'
});

const str = (v) => (v === null || v === undefined ? '' : String(v));

export function validateNote(note) {
  const t = str(note).trim();
  if (t.length > NOTE_MAX) return { ok: false, error: 'Keep the note under ' + NOTE_MAX + ' characters.' };
  if (CONTROL_RE.test(t)) return { ok: false, error: 'Remove the special characters from the note.' };
  return { ok: true, value: t };
}

export function validateWindow(input) {
  const messages = Number(str(input && input.messages).trim()), minutes = Number(str(input && input.minutes).trim());
  const scope = str(input && input.scope).trim() === '' ? 'normal' : str(input && input.scope).trim();
  const errors = {};
  if (WINDOW_SCOPES.indexOf(scope) === -1) errors.scope = 'Choose normal or acceptance test.';
  if (!Number.isInteger(messages) || messages < WINDOW.messagesMin || messages > WINDOW.messagesMax) errors.messages = 'Choose between ' + WINDOW.messagesMin + ' and ' + WINDOW.messagesMax + ' messages.';
  if (!Number.isInteger(minutes) || minutes < WINDOW.minutesMin || minutes > WINDOW.minutesMax) errors.minutes = 'Choose between ' + WINDOW.minutesMin + ' and ' + WINDOW.minutesMax + ' minutes.';
  return { ok: Object.keys(errors).length === 0, errors, values: { messages, minutes, scope } };
}

export function validateSuppress(input) {
  const reason = str(input && input.reason);
  const errors = {};
  if (!SUPPRESS_REASONS.some((r) => r.value === reason)) errors.reason = 'Choose a reason.';
  const n = validateNote(input && input.note);
  if (!n.ok) errors.note = n.error;
  return { ok: Object.keys(errors).length === 0, errors, values: { reason, note: n.ok ? n.value : '' } };
}

/** days = whole days from today (0 = due now). Returns the timestamp to send (ISO) or an error. now is passed in so tests need no clock. */
export function followupDueAt(days, now) {
  const raw = str(days).trim();
  const n = /^\d{1,3}$/.test(raw) ? Number(raw) : NaN;   // digits only: an empty box must never mean "0 days = due now"
  if (!Number.isInteger(n) || n < 0 || n > FOLLOWUP_DAYS_MAX) return { ok: false, error: 'Enter a whole number of days from 0 to ' + FOLLOWUP_DAYS_MAX + '.' };
  const base = (now instanceof Date ? now : new Date()).getTime();
  return { ok: true, iso: new Date(n === 0 ? base - 60 * 1000 : base + n * 24 * 3600 * 1000).toISOString() };
}

/**
 * Pull OUR business footer out of the first e-mail so a follow-up carries the same one. Revision 2: STRICT. The footer is only the closing block that starts at the paragraph
 * naming us ("Mike Butcher" or "Stark Tech Studios") and runs to the end, and only when that block holds BOTH an opt-out line and a postal address with a ZIP code.
 * Anything else (customer-specific text, a quote of someone else's address, a body without our signature) gives '' so the person writes the footer on purpose.
 */
export function footerFrom(body) {
  const paras = str(body).replace(/\r\n/g, '\n').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const ours = (p) => /^(?:Mike Butcher|Stark Tech Studios)\b/i.test(p);
  const isOptOut = (p) => /(unsubscribe|opt[- ]?out|\bSTOP\b|would rather not|do not wish|prefer not to (?:receive|get|hear))/i.test(p);
  let start = -1;
  paras.forEach((p, i) => { if (ours(p)) start = i; });                       // the LAST paragraph that opens with our name
  if (start < 0) return '';
  const block = paras.slice(start);
  if (block.length > 3) return '';
  const text = block.join('\n\n');
  if (!/\b\d{5}\b/.test(text) || !block.some(isOptOut)) return '';
  if (text.length > 700) return '';
  return text;
}

export function starterFollowup(type, footer) {
  const first = type === 'followup_1';
  const body = first
    ? 'Hello,\n\nI wanted to follow up on my note from last week about your website. If it would help, I am happy to share what I noticed and how a small fix could work for you. No pressure either way.'
    : 'Hello,\n\nThis is my last note on this. If improving your website or online booking is ever on your list, I am happy to talk. Otherwise, I wish you a great season ahead.';
  return { subject: first ? 'Following up on my note' : 'One last note', body: body + (footer ? '\n\n' + footer : '') };
}

export const REASON_TEXT = Object.freeze({
  invalid_message_count: 'Choose between 1 and 10 messages.',
  invalid_minutes: 'Choose between 5 and 240 minutes.',
  controls_not_closed: 'Sending is not fully closed right now. Pause sending first, then open a new window.',
  window_already_open: 'A sending window is already open.',
  unresolved_send: 'A send has an unknown result. Resolve it below (check the Sent folder first) before opening another window.',
  nothing_approved: 'No approved message is waiting. Approve a message in the Approval Queue first.',
  more_messages_than_approved: 'You asked for more messages than are approved and waiting.',
  invalid_reason: 'Choose a reason.',
  invalid_note: 'The note is too long or has special characters.',
  invalid_action: 'That action is not recognised.',
  invalid_input: 'Something was missing. Refresh the page and try again.',
  needs_exactly_one_matched_prospect: 'This item has no single matching business, so only "Dismiss" is possible.',
  already_resolved: 'This item was already resolved. Refresh the page.',
  not_found: 'That item no longer exists. Refresh the page.',
  prospect_not_found: 'That business was not found. Refresh the page.',
  prospect_not_releasable: 'This business is do-not-contact or has replied, so the hold cannot be released.',
  not_yet_contacted_use_approval: 'This business has not been e-mailed yet. Use the Approval Queue instead.',
  suppressed: 'This address is on the suppression list.',
  do_not_contact: 'This business is marked do-not-contact.',
  already_replied: 'This business has already replied.',
  no_permission_to_contact: 'This business is not approved to contact.',
  step_out_of_order: 'That follow-up does not come next for this business.',
  prospect_data_incomplete: 'The record is missing its first-contact date.',
  on_hold_no_followup_date: 'This business is on hold (no follow-up date). Set a date first.',
  followup_not_due: 'The follow-up is not due yet.',
  invalid_email: 'The stored e-mail address is not valid.',
  another_message_open: 'This business already has another message waiting (draft or approved).',
  invalid_message_type: 'That follow-up type is not allowed.',
  invalid_subject: 'The subject must be 5 to 200 characters with no placeholder text.',
  invalid_body: 'The message must be 50 to 5000 characters with no placeholder text such as {{name}}.',
  footer_not_configured: 'The compliance footer has not been verified in the database yet, so no message can be saved, approved or sent.',
  other_footer_present: 'The message already ends with a different footer or contact block. Remove it: the verified footer is added for you.',
  footer_text_repeated: 'The footer text already appears inside the message. Remove it: the footer is added for you, once, at the end.',
  empty_body: 'The message is empty.',
  footer_missing: 'This message has no compliance footer. Save it again and the footer is added for you.',
  footer_not_current: 'This message carries an older footer. Save it again and the current footer replaces it.',
  footer_misplaced: 'The footer text is in the wrong place in this message.',
  footer_altered: 'This message contains a different or edited footer.',
  footer_duplicated: 'This message contains the footer more than once.',
  footer_missing_optout: 'The message needs an opt-out line, for example: reply STOP.',
  footer_missing_address: 'The message needs your postal address (with ZIP code).',
  due_date_out_of_range: 'Choose a date within the next ' + FOLLOWUP_DAYS_MAX + ' days.',
  status_not_followup_stage: 'This business is not at a follow-up stage.',
  prospect_id_required: 'Choose a business first.',
  invalid_scope: 'Choose a normal window or an acceptance test window.',
  acceptance_prospects_missing: 'The two acceptance-test businesses do not exist yet. Ask for the acceptance fixtures step first.',
  real_message_approved_revoke_first: 'A real business has an approved message waiting. Take it back to draft first: an acceptance test window must not be able to send to anyone else.',
  window_allowance_used: 'The window already handed out all its messages.',
  window_closed: 'The sending window is closed or ran out.',
  reply_held_for_review: 'A reply from this business is waiting in Held replies. Decide that first.',
  outside_window_scope: 'This message is not part of the open window\'s scope.',
  followup_count_mismatch: 'The follow-up count does not match the stage. Nothing was sent.'
});
export const reasonText = (reason) => REASON_TEXT[str(reason)] || 'The database refused this (' + (str(reason) || 'no reason given') + '). Nothing was changed.';

/** Normalise any of the database answers to { ok, kind, reason, message, data }. Only sts_result "created" / "already_exists" and the two older functions' success shapes count as ok. */
export function outcomeOf(data) {
  const d = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  const result = str(d.result);
  if (result === 'created' || result === 'already_exists') return { ok: true, kind: result, reason: str(d.reason), message: '', data: d };
  if (result === 'refused') return { ok: false, kind: 'refused', reason: str(d.reason), message: reasonText(d.reason), data: d };
  if (d.ok === true) return { ok: true, kind: 'ok', reason: '', message: '', data: d };            if (str(d.status) === 'draft' && str(d.message_id)) return { ok: true, kind: 'revoked', reason: '', message: '', data: d };
  return { ok: false, kind: 'unrecognised', reason: '', message: 'The database answered in a shape this screen does not recognise. Nothing was confirmed: refresh and check.', data: d };
}

/** Extra Gate 9 status fields added by migration 58 (all optional: older databases simply do not have them). */
export function windowOf(raw) {
  const w = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  if (!w) return null;
  const when = (v) => { const t = Date.parse(str(v)); return Number.isNaN(t) ? null : new Date(t).toISOString(); };
  const num = (v) => (v === null || v === undefined || str(v).trim() === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  const scope = str(w.scope) === 'acceptance' ? 'acceptance' : 'normal';
  const seconds = num(w.seconds_left);
  return {
    openedAt: when(w.opened_at), expiresAt: when(w.expires_at), messagesAllowed: num(w.messages_allowed), used: num(w.used), scope: scope,
    // never negative; a database that says "expired" (or 0 seconds left) is trusted, and so is an expiry time in the past
    secondsLeft: seconds === null ? null : Math.max(0, Math.floor(seconds)),
    expired: w.expired === true || (seconds !== null && seconds <= 0) || (when(w.expires_at) !== null && Date.parse(when(w.expires_at)) <= Date.now() && w.expired !== false)
  };
}
export function stuckSendsOf(raw) {
  return (Array.isArray(raw) ? raw : []).filter((s) => s && UUID_RE.test(str(s.message_id))).map((s) => ({ messageId: str(s.message_id), authorizedAt: str(s.authorized_at) || null }));
}
/** Sends handed to the mail server less than 30 minutes ago: they finish by themselves. NOT a problem and nothing to resolve. */
export function inFlightSendsOf(raw) { return stuckSendsOf(raw); }
export function senderTypesOf(raw) {
  return (Array.isArray(raw) ? raw : []).map(str).filter((t) => /^(initial|followup_1|followup_2)$/.test(t));
}

export function replyReasonText(reason) {
  switch (str(reason)) {
    case 'opt_out_unknown_sender': return 'Someone replied STOP, but not from an address in the CRM.';
    case 'known_sender_no_thread_match': return 'A known business replied, but it could not be tied to our message.';
    case 'opt_out_ambiguous': return 'A reply that might be an opt-out. The business is on hold until you decide.';
    default: return str(reason).replace(/_/g, ' ') || 'Held for review';
  }
}
