// Step 877: Deep research (Stage 2) on one discovered business: status, the Business Intelligence Report, its evidence, and (only when every condition holds)
// "Create a draft from this report".
//
// READ-ONLY, apart from that one button. The report is INFORMATION: it is not a prospect, not a verification, not an approval and not a message. Prices are INTERNAL
// guidance for you and are never put into a message. Everything here (report text, evidence, business names) is untrusted and goes onto the page through textContent only.
// The draft button calls ONE database function (admin_draft_from_deep_report) bound to this exact report hash and this exact stage-1 run hash; the database re-checks both
// and every rule, then calls the existing draft function. The draft is created UNAPPROVED. Nothing is scheduled or sent from this screen.

import { h, badge, notice, factList, fmtDateTime } from '../dom.js';
import { openModal } from '../modal.js';
import { review } from '../discoveryActionsLive.js';
import { panel } from '../components/ui.js';
import { run, field, copyButton } from './discoveryReview.js';
import { footerPreview, footerBlocks } from '../components/footerPreview.js';
import { SUBJECT_MAX, BODY_MAX, validateDraft } from '../utilities/review.js';
import { DECISION_TEXT, MODE_TEXT, CHANNEL_TEXT, CLASS_TEXT, usd, shownReport, jobState, transferState, reportView, evidenceRows, budgetSummary, validateTransfer } from '../utilities/deepReport.js';

const SENDING_NOTE = 'Nothing is approved, scheduled or sent from this screen. A draft appears in the Approval Queue as unapproved; you approve it there.';
const ids = (list) => (list && list.length ? h('span', { class: 'cc-muted', text: ' [' + list.join(', ') + ']' }) : null);
const bullets = (items, none) => (items && items.length ? h('ul', { class: 'cc-list' }, items.map((t) => h('li', { text: String(t) }))) : h('p', { class: 'cc-muted', text: none || 'None.' }));

/** Mode, today's use and this month's spend. Shown on the discovery list and on each business. */
export function deepStatusBlock(overview) {
  if (!overview || !overview.available) return h('p', { class: 'cc-muted', text: 'Deep research is not installed yet (the database migration has not been applied).' });
  const b = budgetSummary(overview.settings, overview.budget, overview.claims24);
  return h('div', {},
    factList([
      ['Mode', MODE_TEXT[b.mode] || b.mode],
      ['Businesses researched in the last 24 hours', b.claims24 + ' of ' + b.dailyLimit + ' allowed'],
      ['This month\'s model spend', usd(b.used) + ' of ' + usd(b.monthlyBudget) + ' (reservations count in full until settled)'],
      ['Interrupted or uncertain calls', b.uncertainCount ? b.uncertainCount + ' · ' + usd(b.uncertainMicro) + ' held until reconciled' : 'none']
    ]),
    b.mode === 'off' ? h('p', { class: 'cc-muted', text: 'Deep research is switched off. Nothing runs and nothing is spent until you authorize it.' }) : null);
}

export function deepSummaryPanel(overview) {
  return panel('Deep research (Stage 2): budget and health', deepStatusBlock(overview));
}

function evidencePanel(row) {
  const rows = evidenceRows(row);
  return panel('Evidence ledger (' + rows.length + ' entries)', h('div', {},
    h('p', { class: 'cc-muted', text: 'Every statement in the report cites these entries. Each was made by code from a measurement or a page structure, never by the AI. Addresses are shown as text; nothing here is a link.' }),
    rows.length ? h('ul', { class: 'cc-list' }, rows.map((e) => h('li', {}, h('strong', { text: e.id + ' ' }), badge(e.confidence || '—', e.confidence === 'high' ? 'ok' : e.confidence === 'medium' ? 'info' : 'warn'), ' ', badge(e.type, 'neutral'), ' ', h('span', { class: 'cc-muted', text: e.topic }),
      h('div', { text: e.observation }), h('div', { class: 'cc-muted', text: [e.source ? 'Source: ' + e.source : null, e.at ? 'Observed ' + fmtDateTime(e.at) : null, e.method ? 'Method: ' + e.method : null, e.scope ? 'Scope: ' + e.scope : null].filter(Boolean).join(' · ') })))) : h('p', { class: 'cc-muted', text: 'No evidence entries.' })));
}

function reportPanels(c, row, v, ts, ctx) {
  const dec = DECISION_TEXT[v.decision] || { label: v.decision || '—', kind: 'neutral', help: '' };
  const out = [];
  const head = h('p', {}, badge(dec.label, dec.kind), ' ', badge(row.status === 'ready' ? 'Ready' : 'Measurements only', row.status === 'ready' ? 'ok' : 'warn'), ' ', badge('Revision ' + row.revision, 'neutral'), ' ',
    row.current ? badge('Current', 'ok') : badge('STALE: built on an earlier research run', 'danger'), row.drafted_at ? ' ' : null, row.drafted_at ? badge('A draft was made from it', 'info') : null);
  out.push(panel('Business intelligence report', h('div', {}, head,
    row.current ? null : notice('error', 'Stage 1 research was re-run after this report was written. Do not rely on it, and no draft can be made from it. Run deep research again.'),
    notice('info', dec.help + ' This report is information only. It is not a verification, an approval or a message.'),
    h('p', { text: v.summary || 'No summary.' }),
    factList([['Business type', v.business.business_type || '—'], ['Customers', v.business.customer_types || '—'], ['Service area', v.business.service_area || '—'],
      ['Written by', v.writtenBy === 'model_validated' ? 'Stark AI, then checked by code against the evidence' : 'Code only (the AI text did not pass checks, or was not run)'], ['Generated', v.generatedAt ? fmtDateTime(v.generatedAt) : '—'], ['Report fingerprint', row.report_sha256.slice(0, 12) + '…']]),
    h('h3', { class: 'cc-h3', text: 'Recommendation: ' + dec.label }), bullets(v.reasons),
    h('p', { class: 'cc-muted', text: 'Contact route: ' + (CHANNEL_TEXT[v.channelMode] || '—') + '. A published address is not consent to be contacted.' }))));

  out.push(panel('Customer journey and technology', h('div', {},
    factList([['What was seen', v.journey.verdict ? v.journey.verdict.replace(/_/g, ' ') : '—'], ['Pages read', String(v.journey.pages)], ['Ways to enquire or book', v.journey.ways.length ? bullets(v.journey.ways.map((w) => w.kind.replace(/_/g, ' ') + (w.provider ? ' (' + w.provider + ')' : '') + (w.js ? ' · built by JavaScript' : ''))) : 'none seen'], ['Technology markers', v.technology.length ? v.technology.join(', ') : 'none seen (absence is never inferred)']]),
    v.journey.corrections.length ? notice('warn', 'Stage 1 said something is missing that this deeper read found: ' + v.journey.corrections.map((x) => x.note).join(' ')) : null,
    bullets(v.journey.notes))));

  const group = (key) => h('div', {}, h('h3', { class: 'cc-h3', text: CLASS_TEXT[key] + ' (' + v.findings[key].length + ')' }),
    v.findings[key].length ? h('ul', { class: 'cc-list' }, v.findings[key].map((f) => h('li', {}, badge(f.confidence || '—', 'neutral'), ' ', f.statement, ids(f.evidence), f.relevance ? h('div', { class: 'cc-muted', text: 'Why it matters: ' + f.relevance }) : null))) : h('p', { class: 'cc-muted', text: 'None.' }));
  out.push(panel('Findings', h('div', {}, group('confirmed'), group('potential'), group('unknown'), v.design.length ? h('div', {}, h('h3', { class: 'cc-h3', text: 'Design (measured facts and suggestions)' }), h('ul', { class: 'cc-list' }, v.design.map((d) => h('li', {}, badge(d.kind === 'measured' ? 'Measured' : 'Suggestion', 'neutral'), ' ', d.statement, ids(d.evidence))))) : null,
    v.unknowns.length ? h('div', {}, h('h3', { class: 'cc-h3', text: 'Still unknown' }), bullets(v.unknowns)) : null)));

  out.push(panel('Opportunities and internal scope (not a quote, never shown to the business)', h('div', {},
    notice('warn', 'Internal planning guidance only: ' + (v.pricing.rate ? '$' + v.pricing.rate + ' an hour' : 'hourly rate') + (v.pricing.depositPercent ? ', ' + v.pricing.depositPercent + '% deposit' : '') + '. Hours are planning ranges, not a promise. Prices never go into a message.'),
    v.opportunities.length ? h('ul', { class: 'cc-list' }, v.opportunities.map((o) => h('li', {}, h('strong', { text: o.title }), ' ', badge(o.classification || '—', o.classification === 'confirmed' ? 'ok' : 'info'), o.primary ? ' ' : null, o.primary ? badge('Lead', 'ok') : null, ids(o.evidence),
      h('div', { text: o.why }), h('div', { class: 'cc-muted', text: 'Service: ' + o.service + ' · About ' + o.hours[0] + '–' + o.hours[1] + ' hours · internal guidance $' + o.price[0] + '–$' + o.price[1] + ' (deposit $' + o.deposit[0] + '–$' + o.deposit[1] + ')' }),
      o.deliverables.length ? h('div', { class: 'cc-muted', text: 'Deliverables: ' + o.deliverables.join('; ') }) : null, o.benefits.length ? h('div', { class: 'cc-muted', text: 'Qualitative benefits: ' + o.benefits.join('; ') + ' (no result is promised or estimated)' }) : null))) : h('p', { class: 'cc-muted', text: 'No opportunity is supported by the evidence.' }),
    v.pricing.assumptions.length ? bullets(v.pricing.assumptions) : null)));

  if (v.competitors.length) out.push(panel('Comparable businesses (stored stage-1 reads, names withheld)', h('ul', { class: 'cc-list' }, v.competitors.map((x) => h('li', {}, x.statement, ids(x.evidence))))));
  if (v.security.length) out.push(panel('Passive security observations (internal only: never used in a message)', h('div', {}, h('p', { class: 'cc-muted', text: 'From the stage-1 page read only. No scanning or probing was done. Never mention these to the business as a reason to buy.' }), bullets(v.security.map((s) => s.title + ' · ' + s.status)))));

  // ----- the suggested message and the one action
  const msgBody = [];
  if (v.message) {
    msgBody.push(notice('info', 'A SUGGESTION only. It is not a draft, it is not approved, and it has not been checked by a person. It has no footer: the verified compliance footer is added for you, by the database, when a draft is saved, and you see the complete message before you save and again before you approve.'),
      factList([['Subject', v.message.subject], ['Based on evidence', v.message.basedOn.join(', ') || '—']]), h('pre', { class: 'cc-pre', text: v.message.body }), copyButton(v.message.subject + '\n\n' + v.message.body, 'Copy the suggestion'));
  } else msgBody.push(h('p', { class: 'cc-muted', text: 'The report has no suggested message. Nothing is invented for you.' }));
  if (v.strategy && v.strategy.angle) msgBody.push(factList([['Approach', String(v.strategy.angle).slice(0, 220)], ['Cautions', Array.isArray(v.strategy.cautions) && v.strategy.cautions.length ? v.strategy.cautions.map((x) => String(x).slice(0, 140)).join('; ') : '—']]));
  if (ts.ok) {
    const b = h('button', { type: 'button', class: 'cc-btn cc-btn-primary', text: 'Create a draft from this report…' });
    b.addEventListener('click', () => openDeepDraftDialog(c, row, v, ctx));
    msgBody.push(h('p', {}, b), h('p', { class: 'cc-muted', text: 'You review and edit the text first. The draft is saved UNAPPROVED. ' + SENDING_NOTE }));
  } else msgBody.push(notice('warn', 'No draft can be made from this report yet: ' + ts.reason));
  out.push(panel('Suggested outreach', h('div', {}, ...msgBody)));
  out.push(evidencePanel(row));
  return out;
}

export function openDeepDraftDialog(c, row, v, ctx) {
  const state = { reloadOnClose: false };
  const subject = h('input', { id: 'cc-dd-subject', type: 'text', maxlength: String(SUBJECT_MAX), spellcheck: 'true' });
  const body = h('textarea', { id: 'cc-dd-body', rows: '14', maxlength: String(BODY_MAX), spellcheck: 'true' });
  subject.value = v.message ? v.message.subject : ''; body.value = v.message ? v.message.body : '';
  const confirm = h('input', { id: 'cc-dd-confirm', type: 'checkbox' });   // never ticked for you
  const problems = h('p', { class: 'cc-muted cc-counter' });
  const input = () => ({ subject: subject.value, body: body.value, reportId: row.id, reportSha256: row.report_sha256, runSha256: row.base_run_sha256, confirmed: confirm.checked });
  let button = null;
  const preview = footerPreview({ getBody: () => body.value, intro: 'Your text above plus the verified compliance footer: exactly what will be stored. Nothing is approved or sent.', onResult: (r) => { state.blocked = footerBlocks(r); validate(); } });
  const content = h('div', {},
    notice('info', 'This creates ONE draft for ' + c.name + ' from deep report revision ' + row.revision + '. ' + SENDING_NOTE + ' The verified compliance footer is added for you when you save (see the complete message below), so do not write one here.'),
    factList([['Report', 'revision ' + row.revision + ' · ' + row.report_sha256.slice(0, 12) + '…'], ['Stage-1 research run', row.base_run_sha256.slice(0, 12) + '…'], ['If either changes before you save', 'the save is refused and you are asked to refresh']]),
    field('cc-dd-subject', 'Subject', subject), field('cc-dd-body', 'Message (edit it so it sounds like you)', body), preview.el,
    h('div', { class: 'cc-modal-field' }, h('label', { for: 'cc-dd-confirm' }, confirm, ' I read the evidence behind this message and I can stand behind every statement in it.')),
    problems);
  function validate() {
    const a = validateDraft(input()), t = validateTransfer(input());
    const first = Object.values(a.errors)[0] || Object.values(t.errors)[0];
    problems.textContent = a.ok && t.ok ? body.value.length + ' / ' + BODY_MAX + ' characters · ready to save as a draft.' : first;
    if (button) button.disabled = !(a.ok && t.ok) || !!state.blocked;
  }
  [subject, body].forEach((el) => el.addEventListener('input', () => { validate(); preview.refresh(); })); confirm.addEventListener('change', validate);
  const modal = openModal({ title: 'Create a draft from the report', content, onIdle: () => validate(), onClose: () => { if (state.reloadOnClose) ctx.reload(); },
    actions: [{ label: 'Cancel', onClick: (m) => m.close() }, { label: 'Save as draft', kind: 'primary', onClick: (m) => run(m, ctx, state, () => review.draftFromDeepReport(c.id, input()), () => 'Draft saved for ' + c.name + ' from the deep report. It is NOT approved. Open the Approval Queue to review, edit and approve or reject it.') }] });
  button = modal.buttons[1];
  validate(); preview.refresh(true);
}

/**
 * The deep-research panels for one business. ctx.deep = { available, reports[], jobs[], overview } (see api.getDeepData).
 * opts = { link, phase, identity }. Returns [] when the business is not a candidate for deep research.
 */
export function deepPanels(c, ctx, opts) {
  const d = ctx.deep;
  if (!d) return [];
  if (!d.available) return [panel('Deep research (Stage 2)', h('p', { class: 'cc-muted', text: 'Not installed yet. The database migration for deep research has not been applied, so nothing here is active.' }))];
  const out = [], row = shownReport(c, d.reports), job = jobState(c, d.jobs);
  out.push(panel('Deep research (Stage 2)', h('div', {}, h('p', { text: job.label }), job.stale ? notice('warn', 'That job belongs to an earlier research run.') : null, deepStatusBlock(d.overview),
    h('p', { class: 'cc-muted', text: 'Deep research reads more pages (with their scripts run), measures phone and desktop layout, and has Stark AI write a report from evidence that code collected. It never contacts the business and never submits a form.' }))));
  if (!row) return out;
  const v = reportView(row), ts = transferState(c, row, d.reports, opts.link, opts.phase, opts.identity);
  return out.concat(reportPanels(c, row, v, ts, ctx));
}

/** A page where deep research saw an e-mail address (for the verify dialog's starting point), or null. Never the address itself. */
export function deepPrefill(c, ctx) {
  const d = ctx.deep;
  if (!d || !d.available) return null;
  const row = shownReport(c, d.reports);
  if (!row || !row.current) return null;
  const v = reportView(row);
  if (!v.contact.kinds.includes('email')) return null;
  return v.contact.pages.length === 1 ? { sourceUrl: v.contact.pages[0] } : null;
}
