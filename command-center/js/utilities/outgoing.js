// Outgoing Email History: pure helpers (Step 780). No DOM, no network, no writes. Everything here only READS
// rows that the Command Center already loaded (plus the provider Message-IDs, which the Outgoing screens load
// with one read-only select).
//
// What the database can and cannot tell us (so the screens never claim more than the data says):
//   * status 'sent' + sent_at + provider_message_id  = our sender SUBMITTED the message to the SMTP server and recorded
//     it. That is NOT proof that the recipient's mail server accepted it.
//   * "Recipient-server acceptance" has NO column or table in the database. It is therefore always shown as "not
//     recorded in the database". A delivery trace or Namecheap confirmation done outside the database is a manual
//     fact and is never presented here as a database fact.
//   * The recipient shown is the prospect's CURRENT contact address. The address used at send time is stored only in
//     a private table the browser cannot read, so a later change to the prospect's address would show here.

import { ATTENTION } from '../config.js';
import { humanize } from '../dom.js';
import { messageStatusLabel, messageTypeLabel } from './labels.js';

/** Filter keys, in the order the dropdown shows them. */
export const OUTGOING_STATE_ORDER = ['pending', 'approved', 'uncertain', 'sent', 'failed', 'cancelled'];

export const OUTGOING_STATES = {
  pending:   { label: 'Draft - pending approval', kind: 'warn' },
  approved:  { label: 'Approved - waiting to send', kind: 'info' },
  uncertain: { label: 'Uncertain - send started, no result recorded', kind: 'warn' },
  sent:      { label: 'Sent (SMTP submission recorded)', kind: 'ok' },
  failed:    { label: 'Failed', kind: 'danger' },
  cancelled: { label: 'Cancelled / rejected', kind: 'neutral' },
  other:     { label: 'Other', kind: 'neutral' }
};

/** Shown wherever delivery is discussed. There is deliberately no way to make this say "recorded". */
export const RECIPIENT_ACCEPTANCE = Object.freeze({
  recorded: false,
  headline: 'Not recorded in the database',
  detail: 'The database has no field for recipient-server acceptance. A delivery trace or provider confirmation made ' +
    'outside the database is not shown here unless someone records it.'
});

function ms(value) {
  if (!value) return null; // new Date(null) is 1970: an empty value must stay "unknown"
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? null : t;
}

/**
 * Which outgoing state a message is in.
 * Returns { key, label, kind, stuck }. `stuck` is true only for an uncertain (scheduled) message older than
 * ATTENTION.scheduledStuckMinutes, the same threshold System Status uses.
 */
export function outgoingState(message, now) {
  const m = message || {};
  const at = (now instanceof Date ? now : new Date()).getTime();
  let key = 'other';
  let stuck = false;

  if (m.status === 'failed') key = 'failed';
  else if (m.sent_at || m.status === 'sent') key = 'sent';
  else if (m.status === 'scheduled') {
    key = 'uncertain';
    const limit = ATTENTION.scheduledStuckMinutes;
    const since = ms(m.scheduled_at);
    stuck = typeof limit === 'number' && since !== null && at - since > limit * 60000;
  } else if (m.status === 'approved') key = m.approved === true ? 'approved' : 'other';
  else if (m.status === 'cancelled') key = 'cancelled';
  else if (m.status === 'draft') key = m.approved ? 'other' : 'pending';

  const meta = OUTGOING_STATES[key];
  const label = key === 'other' ? messageStatusLabel(m.status) : meta.label;
  return { key: key, label: label, kind: stuck ? 'danger' : meta.kind, stuck: stuck };
}

/** The provider Message-ID map from the Outgoing screens' own query: id -> Message-ID ('' when none). */
export function providerIdOf(providerIds, messageId) {
  if (!providerIds || !providerIds.available) return '';
  const v = providerIds.byId.get(String(messageId));
  return v ? String(v) : '';
}

/** One row per message for the list, newest activity first. */
export function buildOutgoingRows(snap, providerIds, now) {
  const rows = (snap.messages || []).map((m) => {
    const prospect = snap.prospectsById.get(String(m.prospect_id)) || null;
    return {
      message: m,
      prospect: prospect,
      providerId: providerIdOf(providerIds, m.id),
      state: outgoingState(m, now),
      sortAt: ms(m.sent_at) || ms(m.scheduled_at) || ms(m.created_at) || 0
    };
  });
  rows.sort((a, b) => b.sortAt - a.sortAt);
  return rows;
}

/** Plain-text search: every word must appear in the recipient, company, subject, type, status, Message-ID or message id. */
export function matchesSearch(row, query) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const m = row.message;
  const p = row.prospect || {};
  const hay = [
    p.contact_email, p.company_name, p.contact_name, m.subject, messageTypeLabel(m.message_type),
    messageStatusLabel(m.status), row.state.label, row.providerId, m.id
  ].filter(Boolean).join(' \n ').toLowerCase();
  return words.every((w) => hay.indexOf(w) !== -1);
}

export function filterRows(rows, stateKey, query) {
  return rows.filter((r) => (!stateKey || r.state.key === stateKey) && matchesSearch(r, query));
}

export function stateCounts(rows) {
  const counts = new Map();
  rows.forEach((r) => counts.set(r.state.key, (counts.get(r.state.key) || 0) + 1));
  return counts;
}

function detailsOf(activity) {
  const d = activity && activity.details;
  if (d && typeof d === 'object') return d;
  if (typeof d === 'string') {
    try { const parsed = JSON.parse(d); return parsed && typeof parsed === 'object' ? parsed : {}; } catch (e) { return {}; }
  }
  return {};
}

/** Activities that point at this message (details.outreach_message_id), oldest first. */
export function activitiesForMessage(activities, messageId) {
  const id = String(messageId);
  return (activities || [])
    .filter((a) => String(detailsOf(a).outreach_message_id || '') === id)
    .sort((a, b) => (ms(a.created_at) || 0) - (ms(b.created_at) || 0));
}

/** True when an administrator settled this send by hand (the sent record came from the resolve procedure, not the sender). */
export function wasSettledByAdmin(messageActivities) {
  return (messageActivities || []).some((a) => a.activity_type === 'initial_sent' && detailsOf(a).resolved_by_admin === true);
}

/**
 * The two separate delivery facts. `smtp` says what our sender recorded; `recipient` is always "not recorded".
 *   smtp.recorded: true only when the message is sent (sent_at or status 'sent')
 */
export function deliveryEvidence(message, providerId, messageActivities) {
  const state = outgoingState(message);
  const settled = wasSettledByAdmin(messageActivities);
  let headline;
  let detail;
  if (state.key === 'sent') {
    headline = settled ? 'Marked sent by an administrator after a manual check' : 'Submitted to the SMTP server and recorded as sent';
    detail = providerId
      ? 'Provider Message-ID recorded. This shows the message was handed to the outgoing mail server; it does not show that the recipient\'s server accepted it.'
      : 'No provider Message-ID is recorded for this message.';
  } else if (state.key === 'failed') {
    headline = 'Send failed - recorded as not sent';
    detail = 'The sender recorded a failure. Nothing was recorded as submitted.';
  } else if (state.key === 'uncertain') {
    headline = state.stuck ? 'Uncertain - send started long ago with no result' : 'Uncertain - send started, no result recorded yet';
    detail = 'The message was claimed for sending but no sent or failed result is recorded. Do not resend: check the Sent folder first.';
  } else {
    headline = 'Not submitted';
    detail = 'No send has been recorded for this message.';
  }
  return {
    smtp: { recorded: state.key === 'sent', headline: headline, detail: detail, providerId: providerId || '' },
    recipient: RECIPIENT_ACCEPTANCE
  };
}

export function typeText(message) {
  return message && message.message_type ? messageTypeLabel(message.message_type) : humanize(message && message.message_type);
}
