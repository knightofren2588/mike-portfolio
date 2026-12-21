// The review actions on one discovered business (Step 854): verify it, write its first message, or mark it "not a fit".
//
// This replaces the Terminal intake and draft commands with forms, and ONLY that. Every button calls one of three database functions
// through discoveryActionsLive.js. Each of them re-checks that you are the allowlisted admin and re-applies the existing duplicate,
// suppression, do-not-contact and identity rules; this screen only gives faster feedback. Nothing here approves, schedules or
// sends a message: a draft lands in the Approval Queue as UNAPPROVED, where Approve / Edit / Reject already work.
//
// Everything shown comes from the database and is placed on the page as text only (h() and textarea.value), never as HTML.
// Web addresses are shown as selectable text (the app never makes an outside link clickable): open the business's own site in a new tab yourself.

import { h, notice, factList, badge } from '../dom.js';
import { openModal } from '../modal.js';
import { review } from '../discoveryActionsLive.js';
import { panel } from '../components/ui.js';
import { hrefQueue, hrefProspect } from '../utilities/query.js';
import { validateVerification, validateDraft, suggestDraft, evidenceOf, validateManualContact, nextManualStep, MANUAL_STEPS, FACTS_MIN, FACTS_MAX, SUBJECT_MAX, BODY_MAX, REASON_MAX } from '../utilities/review.js';
import { briefOf } from '../utilities/brief.js';
import { footerPreview, footerBlocks } from '../components/footerPreview.js';

const SENDING_NOTE = 'Nothing is approved, scheduled or sent from this screen. A draft appears in the Approval Queue as unapproved; you approve it there.';

/** Runs `work` with the dialog locked. Success: close, banner, reload. Failure: stay open with the reason; nothing is lost. */
export async function run(modal, ctx, state, work, successText) {
  modal.setError('');
  modal.setBusy(true);
  let outcome;
  try {
    outcome = await work();
  } catch (err) {
    if (err && err.authExpired) { modal.close(); ctx.sessionExpired(); return; }
    modal.setBusy(false);
    modal.setError(err && err.message ? err.message : 'Something went wrong. Nothing was confirmed.');
    if (err && err.stale) state.reloadOnClose = true;
    return;
  }
  if (!outcome.ok) {
    modal.setBusy(false);
    modal.setError(outcome.message);
    if (outcome.findingsAttached || outcome.stale) state.reloadOnClose = true;   // part of it did happen: show the screen as it is now when the dialog closes
    return;
  }
  state.reloadOnClose = false;
  ctx.flash('success', typeof successText === 'function' ? successText(outcome) : successText);
  modal.close();
  ctx.reload();
}

export const field = (id, label, control, hint) => h('div', { class: 'cc-modal-field' }, h('label', { for: id, text: label }), control, hint ? h('p', { class: 'cc-muted', text: hint }) : null);

export function copyButton(text, label) {
  return h('button', {
    type: 'button', class: 'cc-btn', text: label || 'Copy',
    on: { click: (e) => {
      const b = e.currentTarget;
      const done = (t) => { b.textContent = t; setTimeout(() => { b.textContent = label || 'Copy'; }, 1500); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(() => done('Copied'), () => done('Select and copy by hand'));
      else done('Select and copy by hand');
    } }
  });
}

// ---------------------------------------------------------------------------------------------------------------------------------
const STATE_BADGE = { stored: ['Stored', 'ok'], ambiguous: ['Check', 'warn'], missing: ['Missing', 'danger'] };

/** The stored evidence, item by item, with what is missing said plainly. Read-only: it fills nothing in except on your click. */
function evidenceBox(ev, onInsert) {
  const rows = ev.items.map((it) => h('li', {},
    badge(STATE_BADGE[it.state][0], STATE_BADGE[it.state][1]), ' ', h('strong', { text: it.label + (it.value ? ': ' : '') }), it.value ? h('span', { text: it.value }) : null,
    it.note ? h('div', { class: 'cc-muted', text: it.note }) : null));
  const insert = h('button', { type: 'button', class: 'cc-btn', text: 'Use the stored record as a starting point' });
  insert.addEventListener('click', onInsert);
  return h('div', { class: 'cc-modal-field' },
    h('h3', { class: 'cc-h3', text: 'What the research already stored' }),
    h('p', { class: 'cc-muted', text: 'Only stored facts are shown. Nothing is guessed. "Stored" is not "verified": you still open their site and an independent page yourself, and you write and attest to what you checked.' }),
    h('ul', { class: 'cc-list' }, rows),
    h('p', { class: 'cc-muted', text: ev.missing.length ? 'Still needed from you: ' + ev.missing.join(', ') + '.' : 'Everything above is stored, but you still need to check it yourself.' }),
    insert);
}

export function openVerifyDialog(c, ctx, stored) {
  const state = { reloadOnClose: false };
  const ev = stored || evidenceOf(c, null, null);
  const email = h('input', { id: 'cc-v-email', type: 'text', autocomplete: 'off', spellcheck: 'false', maxlength: '254' });
  const source = h('input', { id: 'cc-v-source', type: 'text', autocomplete: 'off', spellcheck: 'false', maxlength: '2048' });
  const evidence = h('input', { id: 'cc-v-evidence', type: 'text', autocomplete: 'off', spellcheck: 'false', maxlength: '2048' });
  const facts = h('textarea', { id: 'cc-v-facts', rows: '5', maxlength: String(FACTS_MAX), spellcheck: 'true' });
  const attest = h('input', { id: 'cc-v-attest', type: 'checkbox' });   // never ticked for you
  if (ev.prefill && ev.prefill.sourceUrl) source.value = ev.prefill.sourceUrl;   // the page the engine saw an address on: check it, edit it or clear it
  const problems = h('p', { class: 'cc-muted cc-counter' });

  const content = h('div', {},
    h('p', { class: 'cc-muted', text: 'This adds the business to your CRM as "needs review", with your verification on record. It does not approve contact and sends nothing. ' + SENDING_NOTE }),
    factList([['Business', c.name], ['City', [c.city, c.state].filter(Boolean).join(', ') || '—'], ['Website as listed', h('span', {}, c.website || '—', ' ', c.website ? copyButton(c.website, 'Copy') : null)]]),
    evidenceBox(ev, () => { if (!facts.value.trim()) { facts.value = ev.summary; validate(); facts.focus(); } else { ctx.flash('info', 'Your notes are not empty, so nothing was inserted. Clear the box first if you want the stored record as a starting point.'); } }),
    field('cc-v-email', 'Business contact address', email, 'Exactly as it is published on their own site. A discovered address is never consent: it is only recorded.'),
    field('cc-v-source', 'Page where that address is published', source, 'The https:// address of that page on their site.'),
    field('cc-v-evidence', 'Independent page that confirms the business', evidence, 'A county, chamber, licence or listing page. Not the public dataset.'),
    field('cc-v-facts', 'What you checked (your own words)', facts, 'For example: own site is current, address matches the county listing, still operating. ' + FACTS_MIN + '–' + FACTS_MAX + ' characters.'),
    h('div', { class: 'cc-modal-field' }, h('label', { for: 'cc-v-attest' }, attest, ' I opened their website and the pages above myself and checked this business.')),
    problems
  );

  let button = null;
  function validate() {
    const r = validateVerification({ email: email.value, sourceUrl: source.value, evidenceUrl: evidence.value, facts: facts.value, attested: attest.checked });
    const first = Object.values(r.errors)[0];
    problems.textContent = r.ok ? 'Ready to verify.' : first;
    if (button) button.disabled = !r.ok;
  }
  [email, source, evidence, facts].forEach((el) => el.addEventListener('input', validate));
  attest.addEventListener('change', validate);

  const modal = openModal({
    title: 'Verify this business',
    content,
    onIdle: () => validate(),
    onClose: () => { if (state.reloadOnClose) ctx.reload(); },
    actions: [
      { label: 'Cancel', onClick: (m) => m.close() },
      {
        label: 'Verify and add to CRM', kind: 'primary',
        onClick: (m) => run(m, ctx, state,
          () => review.verify(c.id, { email: email.value, sourceUrl: source.value, evidenceUrl: evidence.value, facts: facts.value, attested: attest.checked }),
          (o) => c.name + ' was verified and added to the CRM as "needs review". Next: write its first message. ' + (o.kind === 'already_exists' ? '(It was already there.)' : ''))
      }
    ]
  });
  button = modal.buttons[1];
  validate();
}

// ---------------------------------------------------------------------------------------------------------------------------------
export function openDraftDialog(c, findings, ctx) {
  const state = { reloadOnClose: false };
  // the research run on screen is the one stored on the candidate; the findings shown and the database check use THAT run only
  const runSha = typeof c.research_run_sha256 === 'string' ? c.research_run_sha256 : '';
  const shown = (Array.isArray(findings) ? findings : []).filter((f) => f && f.run_sha256 === runSha);
  const sug = suggestDraft(c, shown);
  const subject = h('input', { id: 'cc-d-subject', type: 'text', maxlength: String(SUBJECT_MAX), spellcheck: 'true' });
  const body = h('textarea', { id: 'cc-d-body', rows: '14', maxlength: String(BODY_MAX), spellcheck: 'true' });
  subject.value = sug.subject; body.value = sug.body;   // property assignment: never parsed as HTML
  const problems = h('p', { class: 'cc-muted cc-counter' });
  let button = null;
  const preview = footerPreview({ getBody: () => body.value, intro: 'Your text above plus the verified compliance footer: exactly what will be stored. Nothing is approved or sent.', onResult: (r) => { state.blocked = footerBlocks(r); validate(); } });

  const content = h('div', {},
    notice(sug.state === 'ready' ? 'info' : 'warn', sug.note),
    factList([['Research run shown', runSha ? runSha.slice(0, 12) + '…' + (c.researched_at ? ' · researched ' + new Date(c.researched_at).toLocaleDateString() : '') : 'unknown'], ['If it is re-run before you save', 'the save is refused and you are asked to refresh']]),
    h('p', { class: 'cc-muted', text: 'Saving creates ONE draft for ' + c.name + ' and attaches the research to the prospect. ' + SENDING_NOTE + ' The verified compliance footer is added for you when you save (see the complete message below), so do not write one here.' }),
    sug.basis ? factList([['Based on', sug.basis.service], ['What was seen', sug.basis.observation], ['Source page', sug.basis.source || '—']]) : null,
    field('cc-d-subject', 'Subject', subject),
    field('cc-d-body', 'Message', body),
    preview.el,
    problems
  );

  function validate() {
    const r = validateDraft({ subject: subject.value, body: body.value });
    problems.textContent = r.ok ? body.value.length + ' / ' + BODY_MAX + ' characters · ready to save as a draft.' : Object.values(r.errors)[0];
    if (!runSha) { problems.textContent = 'This page does not know which research run it is showing. Refresh the page.'; if (button) button.disabled = true; return; }
    if (button) button.disabled = !r.ok || !!state.blocked;
  }
  subject.addEventListener('input', validate);
  body.addEventListener('input', () => { validate(); preview.refresh(); });

  const modal = openModal({
    title: 'Write the first message',
    content,
    onIdle: () => validate(),
    onClose: () => { if (state.reloadOnClose) ctx.reload(); },
    actions: [
      { label: 'Cancel', onClick: (m) => m.close() },
      {
        label: 'Save as draft', kind: 'primary',
        onClick: (m) => run(m, ctx, state, () => review.draft(c.id, { subject: subject.value, body: body.value, runSha256: runSha }),
          () => 'Draft saved for ' + c.name + '. It is NOT approved. Open the Approval Queue to review, edit and approve or reject it.')
      }
    ]
  });
  button = modal.buttons[1];
  validate(); preview.refresh(true);
}

// ---------------------------------------------------------------------------------------------------------------------------------
export function openDismissDialog(c, ctx) {
  const state = { reloadOnClose: false };
  const reason = h('textarea', { id: 'cc-x-reason', rows: '3', maxlength: String(REASON_MAX) });
  const content = h('div', {},
    h('p', { class: 'cc-muted', text: 'This takes the business off your "awaiting verification" list. It does not delete anything, and you can restore it later. It is not added to the suppression list.' }),
    factList([['Business', c.name]]),
    field('cc-x-reason', 'Why (optional)', reason, 'For example: closed, a franchise, not a fit.'));
  openModal({
    title: 'Mark as not a fit?',
    content,
    onClose: () => { if (state.reloadOnClose) ctx.reload(); },
    actions: [
      { label: 'Cancel', onClick: (m) => m.close() },
      { label: 'Not a fit', kind: 'danger', onClick: (m) => run(m, ctx, state, () => review.dismiss(c.id, reason.value, false), c.name + ' was marked "not a fit". You can restore it from its page.') }
    ]
  });
}

async function restore(c, ctx, button) {
  button.disabled = true;
  try {
    const o = await review.dismiss(c.id, '', true);
    if (!o.ok) { ctx.flash('error', o.message); button.disabled = false; return; }
    ctx.flash('success', c.name + ' is back on the list.');
    ctx.reload();
  } catch (err) {
    if (err && err.authExpired) { ctx.sessionExpired(); return; }
    ctx.flash('error', err && err.message ? err.message : 'Something went wrong. Nothing was changed.');
    button.disabled = false;
  }
}


// ---------------------------------------------------------------------------------------------------------------------------------
/** The internal sales brief (utilities/brief.js): confirmed / potential / unknown, the one lead finding, service, deliverables, internal price range. */
function briefPanel(brief) {
  if (brief.state === 'no_research') return null;
  const list = (items, fmt) => (items.length ? h('ul', { class: 'cc-list' }, items.map((x) => h('li', { text: fmt(x) }))) : h('p', { class: 'cc-muted', text: 'None.' }));
  const parts = [];
  if (brief.state === 'ready') {
    parts.push(factList([
      ['Recommended service', brief.service],
      ['Lead finding (confirmed)', brief.lead.title + ' - ' + brief.lead.observation + (brief.lead.source ? ' (' + brief.lead.source + ')' : '')],
      ['Proposed deliverables', list(brief.deliverables.map((t) => ({ t })), (x) => x.t)],
      ['Internal price guidance (never in the message)', brief.price.text + ' · ' + brief.price.label + (brief.price.hours ? ' · about ' + brief.price.hours : '')],
      ['Reasoning', list(brief.reasoning.map((t) => ({ t })), (x) => x.t)]
    ]));
    parts.push(h('p', { class: 'cc-muted', text: brief.reminder }));
  } else {
    parts.push(notice('warn', brief.reason));
  }
  if (brief.largerProjects.length) {
    parts.push(h('h3', { class: 'cc-h3', text: 'Larger projects on the record (not for a cold email)' }));
    parts.push(list(brief.largerProjects, (x) => x.title + ' · ' + x.service + ' · internal guidance ' + x.range + ' (' + x.rangeLabel + ')'));
  }
  parts.push(h('h3', { class: 'cc-h3', text: 'Confirmed (' + brief.confirmed.length + ')' }), list(brief.confirmed, (x) => x.title + (x.security ? ' · held back: never used in an email' : '') + ' · ' + x.scope + ' fix'));
  parts.push(h('h3', { class: 'cc-h3', text: 'Potential: check by hand before relying on it (' + brief.potential.length + ')' }), list(brief.potential, (x) => x.title));
  parts.push(h('h3', { class: 'cc-h3', text: 'Unknown: not measured, nothing concluded (' + brief.unknown.length + ')' }), list(brief.unknown, (x) => x.title));
  return panel('Sales brief (internal: not sent, not a quote)', h('div', {}, ...parts));
}

// ---------------------------------------------------------------------------------------------------------------------------------
/**
 * The panels for one business, chosen from where it stands. Returns [] when there is nothing to do here.
 *   c        the candidate row            link   { prospect, messages, suppressed } or null     phase  from phaseOf()
 *   identity identityOf(c)                findings   this business's stored findings rows
 */
export function reviewPanels(c, ctx, opts) {
  const { link, phase, identity, findings, contact } = opts;
  const out = [];
  const runShown = (Array.isArray(findings) ? findings : []).filter((f) => f && f.run_sha256 === c.research_run_sha256);
  const prospect = link && link.prospect;
  const hasInitial = !!(link && Array.isArray(link.messages) && link.messages.some((m) => m && m.message_type === 'initial'));

  if (c.dismissed_at) {
    const b = h('button', { type: 'button', class: 'cc-btn', text: 'Restore to the list' });
    b.addEventListener('click', () => restore(c, ctx, b));
    out.push(panel('Marked "not a fit"', h('div', {}, h('p', { text: 'You took this business off the list' + (c.dismissed_reason ? ': ' + c.dismissed_reason : '.') }), b)));
    return out;
  }

  if (c.research_status === 'done' && identity && identity.usable && phase !== 'blocked') { const bp = briefPanel(briefOf(runShown)); if (bp) out.push(bp); }

  if (!prospect && !c.prospect_id && phase !== 'blocked' && c.crm_status === 'clear') {
    const verify = h('button', { type: 'button', class: 'cc-btn cc-btn-primary', text: 'Verify this business…' });
    const stored = evidenceOf(c, contact, identity);
    // Step 877: a page where deep research saw an e-mail address is offered as a starting point, never as a verified fact; you open it and type the address yourself
    const dp = opts.deepPrefill;
    if (dp && dp.sourceUrl && !(stored.prefill && stored.prefill.sourceUrl) && identity && identity.usable) {
      stored.prefill = { ...(stored.prefill || {}), sourceUrl: dp.sourceUrl };
      stored.items.push({ key: 'deep_contact', label: 'Contact page (deep research)', state: 'ambiguous', value: dp.sourceUrl, note: 'Deep research saw a published e-mail address on this page. Prefilled below as a starting point: open the page yourself and type the address exactly as published.' });
    }
    verify.addEventListener('click', () => openVerifyDialog(c, ctx, stored));
    const no = h('button', { type: 'button', class: 'cc-btn', text: 'Not a fit…' });
    no.addEventListener('click', () => openDismissDialog(c, ctx));
    out.push(panel('Your decision', h('div', {},
      h('p', { class: 'cc-muted', text: 'Open the business\'s own website and an independent listing first. Then verify it (adds it to the CRM as "needs review") or mark it not a fit. ' + SENDING_NOTE }),
      identity && (identity.state === 'untrusted' || identity.state === 'unchecked') ? notice(identity.state === 'untrusted' ? 'error' : 'warn', 'The research could not confirm the listed website is this business\'s own. You can still verify the business yourself, but the research will not be used for a draft until it is re-run.') : null,
      h('div', { class: 'cc-actions-row' }, verify, ' ', no))));
    return out;
  }

  if (prospect && (phase === 'verified' || phase === 'outreach_ready')) {
    if (hasInitial) {
      out.push(panel('First message', h('p', {}, 'A first message already exists. ', h('a', { class: 'cc-link-strong', href: hrefQueue(), text: 'Open the Approval Queue →' }), ' ', h('a', { class: 'cc-link', href: hrefProspect(prospect.id), text: 'Prospect record →' }))));
    } else if (c.research_status === 'done' && identity && identity.usable) {
      const b = h('button', { type: 'button', class: 'cc-btn cc-btn-primary', text: 'Write the first message…' });
      b.addEventListener('click', () => openDraftDialog(c, findings, ctx));
      out.push(panel('First message', h('div', {},
        h('p', { class: 'cc-muted', text: 'The business is verified. A suggested message is prepared from the confirmed finding only; you edit it before it is saved as a draft. ' + SENDING_NOTE }), b)));
    } else {
      out.push(panel('First message', h('p', { class: 'cc-muted', text: c.research_status !== 'done' ? 'Waiting for website research to finish before a message can be written.' : 'The research cannot be used (the website was not confirmed as this business\'s own). Open the real website yourself; no message can be written here yet.' })));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Step 865: "I sent an e-mail by hand". Shown on a prospect's Contact state tab. Bookkeeping only.
const localToday = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

export function openManualContactDialog(p, ctx) {
  const kind = nextManualStep(p);
  const state = { reloadOnClose: false };
  // Only attributes on the dom.js allow-list may be used ("min" is not on it; "max" is). The lower bound (2025-01-01) is enforced by
  // validateManualContact(), which also gates the Record button, so the field does not need a "min" attribute.
  const date = h('input', { id: 'cc-m-date', type: 'date', max: localToday() });
  date.value = localToday();
  const note = h('textarea', { id: 'cc-m-note', rows: '3', maxlength: String(REASON_MAX) });
  const problems = h('p', { class: 'cc-muted cc-counter' });
  const content = h('div', {},
    notice('warn', 'This only RECORDS an e-mail you already sent yourself. It sends nothing, does not confirm that it was delivered, and creates no message record or message id. It stops the automated follow-up from contacting them again for this step.'),
    factList([['Prospect', p.company_name], ['Recording', MANUAL_STEPS[kind] || '—']]),
    field('cc-m-date', 'The day you sent it', date),
    field('cc-m-note', 'Note (optional)', note, 'For example: sent from the mailbox, no reply yet.'),
    problems);
  let button = null;
  function validate() {
    const r = validateManualContact({ kind, date: date.value, note: note.value }, localToday());
    problems.textContent = r.ok ? 'Ready to record.' : Object.values(r.errors)[0];
    if (button) button.disabled = !r.ok;
  }
  date.addEventListener('input', validate); note.addEventListener('input', validate);
  const modal = openModal({
    title: 'Record an e-mail you sent by hand',
    content,
    onIdle: () => validate(),
    onClose: () => { if (state.reloadOnClose) ctx.reload(); },
    actions: [
      { label: 'Cancel', onClick: (m) => m.close() },
      { label: 'Record it', kind: 'primary', onClick: (m) => run(m, ctx, state, () => review.recordManual(p.id, { kind, date: date.value, note: note.value }, localToday()), () => 'Recorded: ' + MANUAL_STEPS[kind] + ' to ' + p.company_name + '. Nothing was sent. No automated follow-up is scheduled for them.') }
    ]
  });
  button = modal.buttons[1];
  validate();
}

/** The panel for the Contact state tab, or null when no step can be recorded (blocked, replied, or nothing follows). */
export function manualContactPanel(p, ctx, blocked) {
  const kind = nextManualStep(p);
  if (blocked || !kind) return null;
  const b = h('button', { type: 'button', class: 'cc-btn', text: 'Record an e-mail I sent by hand…' });
  b.addEventListener('click', () => openManualContactDialog(p, ctx));
  return panel('Sent something yourself?', h('div', {},
    h('p', { class: 'cc-muted', text: 'If you e-mailed this business from your own mailbox (outside the automated sender), record it so the CRM is truthful and a later automated follow-up does not contact them twice. Next step that can be recorded: ' + MANUAL_STEPS[kind] + '. ' + SENDING_NOTE }), b));
}
