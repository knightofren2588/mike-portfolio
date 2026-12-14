// Step 877: deep research (Stage 2) display logic. PURE: no DOM, no network, no database.
//
// A deep report is INFORMATION for the owner: an evidence-backed business intelligence report written by Stark AI from facts that code collected, then
// checked by code. Nothing here approves, verifies, drafts or sends. The one action it supports, "create a draft from this report", is a database function
// that re-checks everything this file only previews (report hash, stage-1 run hash, newest revision, recommendation, e-mail channel, human verification).
//
// Everything in a report is UNTRUSTED text (it came from public web pages and a model). It is read defensively here and placed on the page with textContent only.
import { UUID_RE } from './review.js';

export const DECISION_TEXT = Object.freeze({
  pursue: { label: 'Pursue', kind: 'ok', help: 'The evidence supports a careful, personal first message. It still needs your verification and your approval.' },
  verify_further: { label: 'Verify further', kind: 'warn', help: 'Something is unconfirmed. Look at the business yourself before deciding.' },
  hold: { label: 'Hold', kind: 'neutral', help: 'Not now. Usually because no published way to contact the business was found.' },
  no_outreach: { label: 'No outreach', kind: 'danger', help: 'The evidence does not support contacting this business.' }
});
export const MODE_TEXT = Object.freeze({ off: 'Off', pilot: 'Pilot (only the businesses you listed)', scheduled: 'Scheduled (daily, within the limits)' });
export const CHANNEL_TEXT = Object.freeze({ email: 'E-mail (published)', manual_form: 'Contact form only: manual, never submitted automatically', phone_manual: 'Phone only: manual', none: 'No published way to contact' });
export const CLASS_TEXT = Object.freeze({ confirmed: 'Confirmed (seen or measured)', potential: 'Potential (a hypothesis to check)', unknown: 'Unknown (could not be determined)' });
const SHA_RE = /^[0-9a-f]{64}$/;

const str = (v) => (v === null || v === undefined ? '' : String(v));
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const arr = (v) => (Array.isArray(v) ? v : []);
const clip = (s, n) => str(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim().slice(0, n);

export function usd(micro) {
  const n = Number(micro);
  if (!Number.isFinite(n)) return '—';
  return '$' + (n >= 1e6 ? (n / 1e6).toFixed(2) : (n / 1e6).toFixed(3).replace(/0$/, ''));
}

/** This business's reports, newest revision first, each marked current / stale against the candidate's stage-1 run. */
export function reportsFor(candidate, rows) {
  const run = str(candidate && candidate.research_run_sha256);
  return arr(rows).filter((r) => r && str(r.candidate_id) === str(candidate && candidate.id))
    .map((r) => ({ ...r, current: !!run && r.base_run_sha256 === run }))
    .sort((a, b) => (a.base_run_sha256 === b.base_run_sha256 ? b.revision - a.revision : Date.parse(b.created_at) - Date.parse(a.created_at)));
}

/** The report to show: the newest revision built on the CURRENT stage-1 run; else the newest stale one (shown as stale). */
export function shownReport(candidate, rows) {
  const list = reportsFor(candidate, rows);
  return list.find((r) => r.current) || list[0] || null;
}

export function jobState(candidate, jobs) {
  const run = str(candidate && candidate.research_run_sha256);
  const j = arr(jobs).find((x) => x && str(x.candidate_id) === str(candidate && candidate.id) && x.base_run_sha256 === run) || arr(jobs).find((x) => x && str(x.candidate_id) === str(candidate && candidate.id));
  if (!j) return { state: 'none', label: 'Deep research has not been run for this business.' };
  const err = clip(j.error, 120).replace(/[_:]/g, ' ');
  const map = { claimed: 'Deep research is running or was interrupted (attempt ' + j.attempts + ').', done: 'Deep research finished.', partial: 'Deep research finished with measurements only (the written analysis did not pass checks).',
    failed: 'Deep research failed' + (err ? ': ' + err : '') + (j.next_at ? '; it will be retried after ' + clip(j.next_at, 20) : '; it will not be retried') + '.', skipped: 'Deep research was skipped' + (err ? ': ' + err : '') + '.' };
  return { state: j.status, label: map[j.status] || 'Deep research status: ' + clip(j.status, 20), stale: !!run && j.base_run_sha256 !== run };
}

/**
 * Whether "Create a draft from this report" may be offered, and if not, why. Mirrors admin_draft_from_deep_report, which re-checks all of it.
 * link = { prospect, messages } from the CRM snapshot (or null); phase = phaseOf(); identity = identityOf().
 */
export function transferState(candidate, report, rows, link, phase, identity) {
  const no = (reason) => ({ ok: false, reason });
  if (!report) return no('There is no deep report yet.');
  if (candidate.dismissed_at) return no('You marked this business "not a fit".');
  if (!report.current) return no('This report was built on an earlier research run. Stage 1 was re-run since, so the report is stale and cannot be used. Run deep research again for the new run.');
  const newer = reportsFor(candidate, rows).find((r) => r.base_run_sha256 === report.base_run_sha256 && r.revision > report.revision);
  if (newer) return no('A newer revision of this report exists. Open that one.');
  if (report.status !== 'ready') return no('This report has measurements only (the written analysis did not pass checks), so it cannot create a draft.');
  if (report.decision !== 'pursue') return no('The report does not recommend outreach (' + (DECISION_TEXT[report.decision] || { label: str(report.decision) }).label + ').');
  if (report.channel_mode !== 'email') return no('This business publishes no e-mail address (' + (CHANNEL_TEXT[report.channel_mode] || 'unknown channel') + '). A contact form is never submitted for you; contact them yourself if you decide to.');
  if (!identity || !identity.usable) return no('The research could not confirm the listed website is this business\'s own.');
  const prospect = link && link.prospect;
  if (!prospect || !(phase === 'verified' || phase === 'outreach_ready')) return no('Verify the business yourself first (the "Your decision" panel). A draft can only be made for a verified business.');
  if (link && Array.isArray(link.messages) && link.messages.some((m) => m && m.message_type === 'initial')) return no('A first message already exists for this business. Open the Approval Queue.');
  const m = obj(obj(report.report).s19_suggested_message);
  if (!str(m.subject) || !str(m.body)) return no('The report has no suggested message.');
  return { ok: true, reason: '' };
}

/** Safe view of one report row for rendering. Missing or malformed sections become empty values, never errors. */
export function reportView(row) {
  const r = obj(row && row.report);
  const rec = obj(r.s20_recommendation), price = obj(r.s14_internal_scope_and_pricing), msg = r.s19_suggested_message ? obj(r.s19_suggested_message) : null, j = obj(r.s06_customer_journey), ch = obj(r.s10_contact_channels), sec = obj(r.s16_passive_security_observations);
  const cls = (k) => arr(obj(r.s11_findings)[k]).map((f) => ({ statement: clip(obj(f).statement, 300), evidence: arr(obj(f).evidence).map((e) => clip(e, 8)).slice(0, 6), relevance: clip(obj(f).relevance, 220), confidence: clip(obj(f).confidence, 10), area: clip(obj(f).area, 30) }));
  return {
    summary: clip(r.s01_executive_summary, 800), business: obj(r.s02_business_summary),
    decision: str(rec.decision), reasons: arr(rec.reasons).map((x) => clip(x, 240)).slice(0, 6), channelMode: str(rec.channel_mode),
    identity: obj(r.s03_identity), design: arr(r.s04_design_assessment).map((d) => ({ statement: clip(obj(d).statement, 300), kind: clip(obj(d).kind, 20), evidence: arr(obj(d).evidence).map((e) => clip(e, 8)) })),
    journey: { verdict: clip(j.verdict, 60), ways: arr(j.ways_seen).map((w) => ({ kind: clip(obj(w).kind, 40), provider: obj(w).provider ? clip(obj(w).provider, 60) : '', js: obj(w).js_rendered === true })), corrections: arr(j.stage1_corrections).map((c) => ({ check: clip(obj(c).check_id, 40), note: clip(obj(c).note, 300) })), notes: arr(j.notes).map((n) => clip(n, 300)), pages: arr(obj(j.scope).pages_inspected).length },
    technology: arr(obj(r.s07_technology).detected).map((t) => clip(obj(t).tech, 40) + ' (' + clip(obj(t).category, 30) + ')'),
    contact: { best: clip(ch.best, 20), kinds: arr(ch.kinds).map((k) => clip(k, 10)), pages: arr(ch.pages).map((p) => clip(p, 200)).filter((p) => /^https:\/\//.test(p)) },
    findings: { confirmed: cls('confirmed'), potential: cls('potential'), unknown: cls('unknown') },
    corrections: arr(j.stage1_corrections).length,
    opportunities: arr(r.s13_recommended_services).map((o) => { const x = obj(o), e = obj(x.effort); return { type: clip(x.type, 40), title: clip(x.title, 200), service: clip(x.service, 60), why: clip(x.why, 320), classification: clip(x.classification, 12), primary: x.primary === true, evidence: arr(x.evidence).map((v) => clip(v, 8)), deliverables: arr(x.deliverables).map((d) => clip(d, 200)), benefits: arr(x.benefits_qualitative).map((d) => clip(d, 200)), hours: [Number(e.hours_low) || 0, Number(e.hours_high) || 0], price: [Number(e.price_low_usd) || 0, Number(e.price_high_usd) || 0], deposit: [Number(e.deposit_low_usd) || 0, Number(e.deposit_high_usd) || 0] }; }),
    pricing: { rate: Number(price.hourly_rate_usd) || 0, depositPercent: Number(price.deposit_percent) || 0, primary: price.primary ? obj(price.primary) : null, assumptions: arr(price.assumptions).map((a) => clip(a, 200)) },
    competitors: arr(r.s15_competitor_notes).map((c) => ({ statement: clip(obj(c).statement, 300), evidence: arr(obj(c).evidence).map((e) => clip(e, 8)) })),
    security: arr(sec.items).map((s) => ({ title: clip(obj(s).title, 120), status: clip(obj(s).status, 12) })),
    unknowns: arr(obj(r.s17_unknowns_and_limits).unknowns).map((u) => clip(u, 240)), limits: arr(obj(r.s17_unknowns_and_limits).limits).map((u) => clip(u, 240)),
    strategy: obj(r.s18_outreach_strategy), message: msg ? { subject: clip(msg.subject, 200), body: str(msg.body).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').slice(0, 5000), basedOn: arr(msg.based_on).map((e) => clip(e, 8)) } : null,
    provenance: obj(r.provenance), writtenBy: clip(r.written_by, 30), engine: clip(r.engine_version, 30), generatedAt: clip(r.generated_at, 40)
  };
}

/** The evidence ledger as plain rows (the id is what statements cite). */
export function evidenceRows(row) {
  return arr(row && row.evidence).map((e) => { const x = obj(e); let path = ''; try { path = x.source_url ? new URL(str(x.source_url)).hostname + new URL(str(x.source_url)).pathname : ''; } catch { path = ''; }
    return { id: clip(x.id, 8), type: clip(x.type, 30), topic: clip(x.topic, 30), confidence: clip(x.confidence, 10), source: clip(path, 200), observation: clip(x.observation, 400), method: clip(x.method, 200), scope: clip(x.scope, 260), at: clip(x.observed_at, 40) }; });
}

/** Budget position from the read-only tables. */
export function budgetSummary(settings, budgetRows, claims24) {
  const s = obj(arr(settings)[0] || settings);
  const rows = arr(budgetRows);
  const used = rows.filter((r) => ['reserved', 'uncertain', 'settled'].includes(r.status)).reduce((a, r) => a + (Number(r.amount_micro) || 0), 0);
  const uncertain = rows.filter((r) => r.status === 'uncertain');
  return { mode: str(s.mode) || 'off', dailyLimit: Number(s.daily_limit) || 0, claims24: Number(claims24) || 0, monthlyBudget: Number(s.monthly_budget_micro) || 0, used, uncertainCount: uncertain.length, uncertainMicro: uncertain.reduce((a, r) => a + (Number(r.amount_micro) || 0), 0), perBusiness: Number(s.per_business_micro) || 0 };
}

/** Fast feedback for the transfer dialog (the database re-checks the hashes and every rule). */
export function validateTransfer(input) {
  const errors = {};
  if (!UUID_RE.test(str(input && input.reportId))) errors.report = 'This page does not know which report it is showing. Refresh the page.';
  if (!SHA_RE.test(str(input && input.reportSha256))) errors.report = 'This page does not know the report hash. Refresh the page.';
  if (!SHA_RE.test(str(input && input.runSha256))) errors.run = 'This page does not know which research run it is showing. Refresh the page.';
  if (!(input && input.confirmed === true)) errors.confirmed = 'Tick the box to confirm you read the evidence behind this message.';
  return { ok: Object.keys(errors).length === 0, errors };
}
