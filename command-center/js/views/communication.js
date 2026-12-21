// Communication (Step 876-A): the daily controls for the e-mail engine, in the browser instead of the Terminal.
//   1. Sending control: open a bounded sending window, the emergency pause, and any send whose result is unknown.
//   2. Approved messages waiting: take one back to draft.
//   3. Held replies: decide each one the automation could not decide itself.
//   4. Follow-ups: see what is due, write a follow-up DRAFT, set a date or put a business on hold.
//   (Suppress a contact lives on that business's own page: see suppressPanel below.)
// NOTHING on this screen approves a message or sends e-mail. A follow-up draft lands in the Approval Queue as UNAPPROVED, where Approve / Edit /
// Reject already work. Opening a window only lets already-approved messages be sent, for a limited time and number. Every button calls one
// database function through communicationActionsLive.js; the database re-checks that you are the allowlisted admin and re-applies every rule.
// Everything shown is placed on the page as text only (h() and textarea.value), never as HTML.

import { h, notice, factList, badge, fmtDateTime, fmtRelative, emptyState } from '../dom.js';
import { openModal } from '../modal.js';
import { comm } from '../communicationActionsLive.js';
import { panel, loadingState } from '../components/ui.js';
import { footerPreview, footerBlocks } from '../components/footerPreview.js';
import { messageTypeLabel } from '../utilities/labels.js';
import { sendingReasonText } from '../utilities/operations.js';
import { WINDOW, SUPPRESS_REASONS, NOTE_MAX, FOLLOWUP_DAYS_MAX, starterFollowup, replyReasonText } from '../utilities/communication.js';

export const title = 'Communication';

// ctx.comm lets the tests hand in a fake; in the real app it is always the live binding.
const api = (ctx) => (ctx && ctx.comm) || comm;

/** Runs `work` with the dialog locked. Success: close, banner, reload. Failure: stay open with the reason; nothing is lost. */
async function run(modal, ctx, work, successText) {
  modal.setError('');
  modal.setBusy(true);
  let outcome;
  try { outcome = await work(); }
  catch (err) {
    if (err && err.authExpired) { modal.close(); ctx.sessionExpired(); return; }
    modal.setBusy(false);
    modal.setError(err && err.message ? err.message : 'Something went wrong. Nothing was confirmed.');
    return;
  }
  if (!outcome.ok) { modal.setBusy(false); modal.setError(outcome.message); return; }
  ctx.flash('success', typeof successText === 'function' ? successText(outcome) : successText);
  modal.close();
  ctx.reload();
}

const field = (id, label, control, hint) => h('div', { class: 'cc-modal-field' }, h('label', { for: id, text: label }), control, hint ? h('p', { class: 'cc-muted', text: hint }) : null);
const btn = (label, onClick, kind) => h('button', { type: 'button', class: 'cc-btn' + (kind ? ' cc-btn-' + kind : ''), text: label, on: { click: onClick } });
const noteBox = (id) => h('input', { id: id, type: 'text', maxlength: String(NOTE_MAX), autocomplete: 'off' });
const nameOf = (ctx, id) => { const p = ctx.snap && ctx.snap.prospectsById && ctx.snap.prospectsById.get(String(id)); return p ? p.company_name : 'this business'; };

// ---------------------------------------------------------------------------------------------------------------- 1. sending control
export function openWindowDialog(send, ctx) {
  const waiting = send && send.approvedWaiting !== null && send.approvedWaiting !== undefined ? send.approvedWaiting : 0;
  const messages = h('input', { id: 'cc-win-messages', type: 'text', inputmode: 'numeric', maxlength: '2', autocomplete: 'off' });
  const minutes = h('input', { id: 'cc-win-minutes', type: 'text', inputmode: 'numeric', maxlength: '3', autocomplete: 'off' });
  messages.value = String(Math.max(WINDOW.messagesMin, Math.min(waiting, WINDOW.messagesMax)));
  minutes.value = String(WINDOW.minutesDefault);
  const scopes = [{ value: 'normal', label: 'Normal: any message I have approved' }, { value: 'acceptance', label: 'Acceptance test: ONLY the two designated test businesses (nobody else can be sent to)' }]
    .map((s, i) => { const input = h('input', { id: 'cc-win-scope-' + s.value, type: 'radio', name: 'cc-win-scope', value: s.value }); if (i === 0) input.checked = true; return { s, input }; });
  openModal({
    title: 'Open a sending window?',
    content: h('div', {},
      h('p', { class: 'cc-muted', text: 'This lets the sender e-mail messages you have ALREADY approved, up to the number below, until the time runs out. Then it closes by itself. ' + waiting + ' approved message(s) are waiting. Nothing is approved or changed by this.' }),
      scopes.map((x) => h('div', { class: 'cc-modal-field' }, h('label', { for: 'cc-win-scope-' + x.s.value, text: x.s.label }), x.input)),
      field('cc-win-messages', 'How many messages, at most (' + WINDOW.messagesMin + ' to ' + WINDOW.messagesMax + ')', messages),
      field('cc-win-minutes', 'Open for how many minutes (' + WINDOW.minutesMin + ' to ' + WINDOW.minutesMax + ')', minutes, 'The sender sends about one message every 10 minutes, so allow roughly 10 minutes per message plus a little extra.')),
    actions: [
      { label: 'Cancel', onClick: (m) => m.close() },
      { label: 'Open window', kind: 'primary', onClick: (m) => run(m, ctx, () => api(ctx).openWindow({ messages: messages.value, minutes: minutes.value, scope: (scopes.find((x) => x.input.checked) || scopes[0]).s.value }),
        (o) => (o.data.scope === 'acceptance' ? 'Acceptance-test window open' : 'Sending window open') + ' for up to ' + (o.data.messages_allowed || '?') + ' message(s). Pause it any time from this page.') }
    ]
  });
}

export function openPauseDialog(ctx) {
  openModal({
    title: 'Pause all sending now?',
    content: h('p', { class: 'cc-muted', text: 'This closes any open window (including one that has run out) and sets the sending switch to OFF with a cap of 0. A message picked up but not yet handed to the mail server will stop. It does not cancel approved messages. A message that was ALREADY handed to the mail server cannot be called back: it finishes by itself.' }),
    actions: [
      { label: 'Cancel', onClick: (m) => m.close() },
      { label: 'Pause sending', kind: 'danger', onClick: (m) => run(m, ctx, () => api(ctx).pause(),
        (o) => 'Sending is paused (off, cap 0).' + (o.data.claimed_will_stop ? ' ' + o.data.claimed_will_stop + ' message(s) picked up but not yet handed to the mail server will stop.' : '') + (o.data.authorized_in_flight ? ' ' + o.data.authorized_in_flight + ' message(s) were ALREADY handed to the mail server: they cannot be called back and will finish by themselves.' : '')) }
    ]
  });
}

export function openResolveDialog(stuck, ctx) {
  const pid = h('input', { id: 'cc-stale-pid', type: 'text', maxlength: '300', autocomplete: 'off', spellcheck: 'false' });
  const sentBtn = { label: 'I SAW it in the Sent folder: mark sent', kind: 'primary', onClick: (m) => run(m, ctx, () => api(ctx).resolveStale(stuck.messageId, 'mark_sent', pid.value), 'Marked as sent. The message will not be sent again.') };
  const failBtn = { label: 'I am SURE it was NOT sent: mark failed', kind: 'danger', onClick: (m) => run(m, ctx, () => api(ctx).resolveStale(stuck.messageId, 'mark_failed', ''), 'Marked as failed. Nothing was sent. You can approve the message again later.') };
  openModal({
    title: 'What happened to this message?',
    content: h('div', {},
      h('p', { class: 'cc-muted', text: 'The sender handed this message to the mail server but never reported back. Open the webmail Sent folder and look for it BEFORE choosing. If you are not sure, close this and do nothing: no new sending window can open until this is resolved, so nothing can be sent twice.' }),
      field('cc-stale-pid', 'Message-ID from the Sent copy (optional, only if you marked it sent)', pid)),
    actions: [{ label: 'Close', onClick: (m) => m.close() }, failBtn, sentBtn]
  });
}

/** One line about the sending window. An expired window is shown as EXPIRED with 0 seconds left (never a negative countdown). */
export function windowText(win, now) {
  if (!win) return 'closed';
  const scope = win.scope === 'acceptance' ? 'ACCEPTANCE TEST (the two test businesses only) · ' : '';
  const used = (win.used === null || win.used === undefined ? '?' : win.used) + ' of ' + (win.messagesAllowed === null ? '?' : win.messagesAllowed) + ' message(s) used';
  if (win.expired) return scope + 'EXPIRED' + (win.expiresAt ? ' at ' + fmtDateTime(win.expiresAt) : '') + ', 0 seconds left · ' + used + ' · it sends nothing more: pause to close it';
  const left = win.secondsLeft !== null && win.secondsLeft !== undefined ? win.secondsLeft : Math.max(0, Math.floor((Date.parse(win.expiresAt) - now.getTime()) / 1000));
  return scope + 'OPEN until ' + fmtDateTime(win.expiresAt) + ' (' + Math.floor(left / 60) + ' min ' + (left % 60) + ' s left) · ' + used;
}

function sendingPanel(ctx) {
  const send = ctx.sending, now = new Date();
  if (!send || !send.available) {
    return panel('Sending control', notice('warn', 'The sending status could not be read. ' + sendingReasonText(send && send.reason) + ' Nothing is assumed about whether sending is on.'));
  }
  const body = [];
  if (!send.hasWindowFeature) {
    body.push(notice('info', 'The sending-window feature is not installed in the database yet (migration 58). Until it is, sending can only be changed with your Terminal steps.'));
  }
  const win = send.window;
  const rows = [
    ['Sending switch', send.sending === 'on' ? 'ON' : send.sending === 'off' ? 'OFF' : 'unrecognised'],
    ['Daily cap', send.dailyCap === null ? 'unreadable' : String(send.dailyCap)],
    ['Sending window', windowText(win, now)],
    ['Approved, waiting to send', send.approvedWaiting === null ? 'unreadable' : String(send.approvedWaiting)],
    ['Handed to the mail server, finishing by itself', send.authorizedInFlight === null ? 'unreadable' : String(Math.max(0, send.authorizedInFlight - send.stuckSends.length))],
    ['Message types the sender can send', send.senderTypes.length ? send.senderTypes.map(messageTypeLabel).join(', ') : 'not reported']
  ];
  body.push(factList(rows));
  const missing = ['initial', 'followup_1', 'followup_2'].filter((t) => send.senderTypes.indexOf(t) === -1);
  if (send.hasWindowFeature && send.senderTypes.length && missing.length) {
    body.push(h('p', { class: 'cc-muted', text: 'The database sender cannot send: ' + missing.map(messageTypeLabel).join(', ') + '. Those can be drafted and approved but will not be sent.' }));
  }
  if (send.inFlightSends && send.inFlightSends.length) {
    body.push(notice('info', send.inFlightSends.length + ' message(s) were handed to the mail server a moment ago and are finishing by themselves. This is normal: nothing to resolve and they cannot be called back. If one is still unreported after 30 minutes it will appear below.'));
  }
  const canOpen = send.hasWindowFeature && send.sending === 'off' && !win && (send.approvedWaiting || 0) > 0 && send.stuckSends.length === 0;
  const expiredWin = !!(win && win.expired);
  const open = btn('Open a sending window…', () => openWindowDialog(send, ctx), 'primary');
  const pause = btn(expiredWin ? 'Close the expired window (pause)' : 'Pause all sending now', () => openPauseDialog(ctx), 'danger');
  if (!canOpen) open.disabled = true;
  body.push(h('div', { class: 'cc-toolbar' }, open, send.hasWindowFeature ? pause : null));
  if (send.hasWindowFeature && !canOpen) {
    body.push(h('p', { class: 'cc-muted', text: win ? (expiredWin ? 'The window ran out. Pause (above) to close it, then open a new one.' : 'A window is already open.') : send.stuckSends.length ? 'Resolve the send below first.' : (send.approvedWaiting || 0) === 0 ? 'No approved message is waiting. Approve one in the Approval Queue first.' : 'Sending is not fully off. Pause it first.' }));
  }
  if (send.stuckSends.length) {
    body.push(h('h3', { class: 'cc-h3', text: 'A send with an unknown result' }));
    body.push(notice('error', 'Check the Sent folder first. Do not resend. No new window can open until each of these is resolved.'));
    send.stuckSends.forEach((s) => body.push(h('div', { class: 'cc-toolbar' },
      h('span', { text: nameOfMessage(ctx, s.messageId) + (s.authorizedAt ? ' · handed over ' + fmtDateTime(s.authorizedAt) : '') }),
      btn('Resolve…', () => openResolveDialog(s, ctx)))));
  }
  return panel('Sending control', h('div', {}, body));
}

function nameOfMessage(ctx, messageId) {
  const m = ctx.snap && ctx.snap.messages && ctx.snap.messages.find((x) => String(x.id) === String(messageId));
  return m ? nameOf(ctx, m.prospect_id) + ' (' + messageTypeLabel(m.message_type) + ')' : 'A message';
}

// ---------------------------------------------------------------------------------------------------------------- 2. approved and waiting
export function openRevokeDialog(m, ctx) {
  const reason = noteBox('cc-revoke-reason');
  openModal({
    title: 'Take this message back to draft?',
    content: h('div', {},
      h('p', { class: 'cc-muted', text: nameOf(ctx, m.prospect_id) + ' · ' + messageTypeLabel(m.message_type) + ' · "' + (m.subject || '(blank subject)') + '". It stops being approved and will not be sent. You can edit and approve it again later.' }),
      field('cc-revoke-reason', 'Reason (optional)', reason)),
    actions: [
      { label: 'Cancel', onClick: (x) => x.close() },
      { label: 'Take back to draft', kind: 'danger', onClick: (x) => run(x, ctx, () => api(ctx).revokeApproval(m.id, reason.value), 'The message is a draft again. Nothing was sent.') }
    ]
  });
}

function approvedPanel(ctx) {
  const rows = (ctx.snap.messages || []).filter((m) => m.status === 'approved' || m.status === 'scheduled');
  if (!rows.length) return panel('Approved messages waiting', emptyState('No approved message is waiting to be sent.'));
  return panel('Approved messages waiting', h('div', {}, rows.map((m) => h('div', { class: 'cc-toolbar' },
    h('span', { text: nameOf(ctx, m.prospect_id) + ' · ' + messageTypeLabel(m.message_type) + ' · ' + (m.subject || '(blank subject)') + (m.status === 'scheduled' ? ' · being handed to the sender' : '') }),
    m.status === 'approved' ? btn('Take back to draft…', () => openRevokeDialog(m, ctx), 'danger') : null))));
}

// ---------------------------------------------------------------------------------------------------------------- suppress (prospect page)
export function openSuppressDialog(p, ctx) {
  const radios = SUPPRESS_REASONS.map((r, i) => {
    const input = h('input', { id: 'cc-sup-' + r.value, type: 'radio', name: 'cc-sup-reason', value: r.value });
    if (i === 0) input.checked = true;
    return { r, input };
  });
  const note = noteBox('cc-sup-note');
  openModal({
    title: 'Stop contacting ' + (p.company_name || 'this business') + '?',
    content: h('div', {},
      h('p', { class: 'cc-muted', text: 'This marks the business do-not-contact, adds its address to the suppression list and cancels any message that is waiting to be sent. It cannot be undone from this screen. It sends nothing.' }),
      radios.map((x) => h('div', { class: 'cc-modal-field' }, h('label', { for: 'cc-sup-' + x.r.value, text: x.r.label }), x.input)),
      field('cc-sup-note', 'Note (optional)', note)),
    actions: [
      { label: 'Cancel', onClick: (m) => m.close() },
      { label: 'Suppress this contact', kind: 'danger', onClick: (m) => run(m, ctx, () => api(ctx).suppress(p.id, { reason: (radios.find((x) => x.input.checked) || radios[0]).r.value, note: note.value }),
        (o) => (p.company_name || 'The business') + ' is suppressed.' + (o.data.cancelled ? ' ' + o.data.cancelled + ' waiting message(s) were cancelled.' : '')) }
    ]
  });
}

/** Shown on a business's own page. Null when it is already do-not-contact. */
export function suppressPanel(p, ctx, blocked) {
  if (blocked) return null;
  return panel('Stop contacting this business', h('div', {},
    h('p', { class: 'cc-muted', text: 'Use this if they bounced, replied STOP, or asked not to be contacted. It adds them to the suppression list and cancels anything waiting to be sent.' }),
    btn('Suppress this contact…', () => openSuppressDialog(p, ctx), 'danger')));
}

// ---------------------------------------------------------------------------------------------------------------- 3. held replies
export function openReplyDialog(item, action, ctx) {
  const note = noteBox('cc-reply-note');
  const words = {
    dismiss: ['Dismiss this item?', 'It is not about outreach (a newsletter, spam). No business is changed.', 'Dismiss', 'The item was dismissed.', 'primary'],
    mark_replied: ['Mark as a real reply?', 'The business is marked as replied, its follow-up date is cleared and any waiting message is cancelled.', 'Mark as replied', 'Marked as replied. Nothing further will be sent to them.', 'primary'],
    suppress: ['Suppress this contact?', 'It is a STOP. The business becomes do-not-contact, its address is suppressed and waiting messages are cancelled.', 'Suppress', 'Suppressed. Nothing further will be sent to them.', 'danger'],
    release_hold: ['Release the hold?', 'It was NOT an opt-out. The business is allowed to be contacted again. No follow-up date is set: set one on purpose below.', 'Release hold', 'Hold released. Set a follow-up date when you are ready.', 'primary']
  }[action];
  openModal({
    title: words[0],
    content: h('div', {}, h('p', { class: 'cc-muted', text: (item.matched && item.matched[0] ? item.matched[0].company_name + ': ' : '') + words[1] }), field('cc-reply-note', 'Note (optional)', note)),
    actions: [
      { label: 'Cancel', onClick: (m) => m.close() },
      { label: words[2], kind: words[4], onClick: (m) => run(m, ctx, () => api(ctx).resolveReply(item.id, action, note.value), words[3]) }
    ]
  });
}

function replyRow(item, ctx, now) {
  const one = Array.isArray(item.matched) && item.matched.length === 1;
  const who = Array.isArray(item.matched) && item.matched.length ? item.matched.map((m) => m.company_name).join(', ') : 'no matching business';
  return h('div', { class: 'cc-stack' },
    h('p', {}, h('strong', { text: who }), ' · ', badge(replyReasonText(item.reason), 'warn'), ' · ', h('span', { class: 'cc-muted', text: fmtDateTime(item.created_at) + ' (' + fmtRelative(item.created_at, now) + ')' })),
    h('div', { class: 'cc-toolbar' },
      btn('Dismiss…', () => openReplyDialog(item, 'dismiss', ctx)),
      one ? btn('Real reply…', () => openReplyDialog(item, 'mark_replied', ctx)) : null,
      one ? btn('It is a STOP…', () => openReplyDialog(item, 'suppress', ctx), 'danger') : null,
      one && item.reason === 'opt_out_ambiguous' ? btn('Not an opt-out…', () => openReplyDialog(item, 'release_hold', ctx)) : null));
}

function loadInto(box, ctx, loader, draw) {
  box.appendChild(loadingState('Loading…'));
  loader().then((rows) => { if (!box.parentNode) return; while (box.firstChild) box.removeChild(box.firstChild); box.appendChild(draw(rows)); },
    (err) => {
      if (!box.parentNode) return;
      if (err && err.authExpired) { ctx.sessionExpired(); return; }
      while (box.firstChild) box.removeChild(box.firstChild);
      box.appendChild(notice('warn', (err && err.message ? err.message : 'Could not load this list.') + ' The rest of the page still works.'));
    });
}

function repliesPanel(ctx) {
  const box = h('div', {});
  loadInto(box, ctx, () => api(ctx).listReplies(false), (rows) => {
    if (!rows.length) return emptyState('No reply is waiting for your decision.');
    const now = new Date();
    return h('div', {}, h('p', { class: 'cc-muted', text: rows.length + ' item(s). A reply the automation could not decide on its own is held here. A business that might have opted out is paused until you decide.' }), rows.map((i) => replyRow(i, ctx, now)));
  });
  return panel('Held replies', box);
}

// ---------------------------------------------------------------------------------------------------------------- 4. follow-ups
export function openFollowupDraftDialog(c, ctx) {
  // Step 880-A: the verified footer is added by the DATABASE when the draft is saved. The browser no longer copies a footer from the first email (that is how a follow-up
  // inherited "no footer" from a first email that had none).
  const starter = starterFollowup(c.next_type, '');
  const subject = h('input', { id: 'cc-fu-subject', type: 'text', maxlength: '200', spellcheck: 'true' });
  const body = h('textarea', { id: 'cc-fu-body', rows: '12', maxlength: '5000', spellcheck: 'true' });
  subject.value = starter.subject; body.value = starter.body;
  let createButton = null, blocked = false;
  const preview = footerPreview({ getBody: () => body.value, intro: 'Your text above plus the verified compliance footer: exactly what will be stored. Nothing is approved or sent.', onResult: (r) => { blocked = footerBlocks(r); if (createButton) createButton.disabled = blocked; } });
  body.addEventListener('input', () => preview.refresh());
  const modal = openModal({
    onIdle: () => { if (createButton) createButton.disabled = blocked; },
    title: 'Write the ' + messageTypeLabel(c.next_type) + ' draft for ' + c.company_name,
    content: h('div', {},
      h('p', { class: 'cc-muted', text: 'This creates a DRAFT only. It is not approved and nothing is sent. Edit it freely, then approve it in the Approval Queue.' + (c.sender_enabled === false ? ' Note: the sender cannot send this type yet.' : '') }),
      field('cc-fu-subject', 'Subject', subject), field('cc-fu-body', 'Message', body), preview.el),
    actions: [
      { label: 'Cancel', onClick: (m) => m.close() },
      { label: 'Create draft', kind: 'primary', onClick: (m) => run(m, ctx, () => api(ctx).createFollowupDraft(c.id, c.next_type, subject.value, body.value),
        (o) => o.kind === 'already_exists' ? 'A follow-up already exists for this business. Open the Approval Queue.' : 'Draft created. It is NOT approved. Review it in the Approval Queue.') }
    ]
  });
  createButton = modal.buttons[1]; preview.refresh(true);
}

export function openScheduleDialog(c, ctx) {
  const days = h('input', { id: 'cc-fu-days', type: 'text', inputmode: 'numeric', maxlength: '2', autocomplete: 'off' });
  days.value = '0';
  const note = noteBox('cc-fu-note');
  openModal({
    title: 'Set the follow-up date for ' + c.company_name,
    content: h('div', {},
      h('p', { class: 'cc-muted', text: 'Enter how many days from today the follow-up should come due (0 = due now, up to ' + FOLLOWUP_DAYS_MAX + '). This only sets a date. It sends nothing and creates no message.' }),
      field('cc-fu-days', 'Days from today', days), field('cc-fu-note', 'Note (optional)', note)),
    actions: [
      { label: 'Cancel', onClick: (m) => m.close() },
      { label: 'Save date', kind: 'primary', onClick: (m) => run(m, ctx, () => api(ctx).scheduleFollowup(c.id, days.value, note.value, new Date()), 'Follow-up date saved.') }
    ]
  });
}

export function openHoldDialog(c, ctx) {
  const note = noteBox('cc-hold-note');
  openModal({
    title: 'Put ' + c.company_name + ' on hold?',
    content: h('div', {}, h('p', { class: 'cc-muted', text: 'The follow-up date is cleared, so no follow-up can be written for this business until you set a date again. It sends nothing.' }), field('cc-hold-note', 'Note (optional)', note)),
    actions: [
      { label: 'Cancel', onClick: (m) => m.close() },
      { label: 'Put on hold', kind: 'primary', onClick: (m) => run(m, ctx, () => api(ctx).scheduleFollowup(c.id, null, note.value, new Date()), 'Put on hold.') }
    ]
  });
}

function followupRow(c, ctx, now) {
  const state = c.on_hold ? ['On hold', 'warn'] : c.due ? ['Due', 'ok'] : ['Not due until ' + fmtDateTime(c.next_followup_at), 'neutral'];
  const canDraft = c.due && !c.on_hold && !c.suppressed && !c.reply_held && c.approved_to_contact && !c.existing_message_status && !c.other_open_message;
  const why = c.suppressed ? 'on the suppression list' : c.reply_held ? 'a reply is waiting in Held replies: decide it first (no follow-up can be written or sent meanwhile)' : c.existing_message_status ? 'a ' + messageTypeLabel(c.next_type) + ' already exists (' + c.existing_message_status + ')' : c.other_open_message ? 'another message is waiting' : !c.approved_to_contact ? 'not approved to contact' : null;
  return h('div', { class: 'cc-stack' },
    h('p', {}, h('strong', { text: c.company_name }), ' · next: ', messageTypeLabel(c.next_type), ' · ', badge(state[0], state[1]), why ? h('span', { class: 'cc-muted', text: ' · ' + why }) : null),
    h('div', { class: 'cc-toolbar' },
      canDraft ? btn('Write ' + messageTypeLabel(c.next_type) + ' draft…', () => openFollowupDraftDialog(c, ctx), 'primary') : null,
      !c.suppressed ? btn('Set date…', () => openScheduleDialog(c, ctx)) : null,
      !c.on_hold && !c.suppressed ? btn('Put on hold…', () => openHoldDialog(c, ctx)) : null));
}

function followupsPanel(ctx) {
  const box = h('div', {});
  loadInto(box, ctx, () => api(ctx).listFollowups(), (rows) => {
    if (!rows.length) return emptyState('No business is at a follow-up stage yet.');
    const now = new Date();
    return h('div', {}, h('p', { class: 'cc-muted', text: 'Businesses that were e-mailed, have not replied and are not do-not-contact. A first follow-up becomes due 7 days after the first e-mail. Anyone with no date is on hold.' }), rows.map((c) => followupRow(c, ctx, now)));
  });
  return panel('Follow-ups', box);
}

// ---------------------------------------------------------------------------------------------------------------- page
export function render(container, ctx) {
  container.appendChild(h('h1', { class: 'cc-h1', text: 'Communication' }));
  container.appendChild(notice('info', 'Nothing on this page approves a message or sends e-mail by itself. Approving stays in the Approval Queue. A sending window only lets messages you already approved go out, for a limited time and number.'));
  container.appendChild(sendingPanel(ctx));
  container.appendChild(approvedPanel(ctx));
  container.appendChild(repliesPanel(ctx));
  container.appendChild(followupsPanel(ctx));
}
