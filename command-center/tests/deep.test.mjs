// Step 877: deep research on the Command Center: pure logic, the one database call, and the rendered screens (fake DOM, no network, no browser).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { JS_DIR } from './helpers.mjs';
import { installFakeDom, resetPage } from './fakeDom.mjs';

const doc = installFakeDom();
const { load } = await import('./helpers.mjs');
const D = await load('utilities/deepReport.js');
const A = await load('discoveryActions.js');
const view = await load('views/discoveryDeep.js');
const modal = await load('modal.js');

test.beforeEach(() => { modal.closeActiveModal(); resetPage(doc); });

const RUN = 'a'.repeat(64), RUN2 = 'b'.repeat(64), REP = 'c'.repeat(64);
const CID = '11111111-2222-4333-8444-555555555555', RID = '99999999-2222-4333-8444-555555555555', RID2 = '88888888-2222-4333-8444-555555555555';
const cand = { id: CID, name: 'Example Plumbing', research_status: 'done', research_run_sha256: RUN, crm_status: 'in_crm', prospect_id: 'p1', research_summary: { identity: { verdict: 'match' } } };
const idn = { usable: true, state: 'confirmed' };
const link = { prospect: { id: 'p1' }, messages: [] };
const MSG = { subject: 'A question about your website', body: 'Hello,\n\nI looked at your website on my phone and the contact page was easy to find. ' + 'x '.repeat(30) + '\n\nThank you for your time,\nMike' };
function report(over) {
  return { id: RID, candidate_id: CID, job_id: 'j', base_run_sha256: RUN, revision: 1, status: 'ready', decision: 'pursue', channel_mode: 'email', created_at: '2026-12-14T15:00:00Z', report_sha256: REP, evidence_sha256: 'd'.repeat(64), engine_version: 'stark-deep/1', drafted_at: null,
    evidence: [{ id: 'E1', source_url: 'https://example.test/contact', type: 'page_structure', topic: 'journey', observation: 'The contact page shows a form.', confidence: 'high', method: 'rendered', scope: 'desktop', observed_at: '2026-12-14T15:00:00Z' }],
    report: { written_by: 'model_validated', engine_version: 'stark-deep/1', generated_at: '2026-12-14T15:00:00Z', s01_executive_summary: 'A small plumbing business with a clear contact page.', s02_business_summary: { business_type: 'Plumbing' },
      s06_customer_journey: { verdict: 'enquiry_form_present', ways_seen: [{ kind: 'form', provider: null, js_rendered: true }], scope: { pages_inspected: ['a', 'b'] }, notes: [], stage1_corrections: [{ check_id: 'no_contact_form', note: 'A form exists after scripts ran.' }] },
      s07_technology: { detected: [{ tech: 'WordPress', category: 'cms' }] }, s10_contact_channels: { best: 'email', kinds: ['email'], pages: ['https://example.test/contact'] },
      s11_findings: { confirmed: [{ statement: 'The contact page shows a form.', evidence: ['E1'], relevance: 'Customers can enquire.', confidence: 'high', area: 'journey' }], potential: [], unknown: [] },
      s13_recommended_services: [{ type: 'seo_local_basics', title: 'Local search basics', service: 'SEO', why: 'Measured gaps.', classification: 'potential', primary: true, evidence: ['E1'], deliverables: ['Titles'], benefits_qualitative: ['Easier to find'], effort: { hours_low: 3, hours_high: 6, price_low_usd: 225, price_high_usd: 450, deposit_low_usd: 56, deposit_high_usd: 113 } }],
      s14_internal_scope_and_pricing: { hourly_rate_usd: 75, deposit_percent: 25, assumptions: ['Not a quote.'] },
      s17_unknowns_and_limits: { unknowns: ['Internal systems'], limits: [] }, s18_outreach_strategy: { angle: 'Plain and low pressure', cautions: ['No prices'] },
      s19_suggested_message: { subject: MSG.subject, body: MSG.body, based_on: ['E1'] }, s20_recommendation: { decision: 'pursue', reasons: ['Evidence supports a message.'], channel_mode: 'email' } },
    ...(over || {}) };
}
const withCurrent = (r, run) => ({ ...r, current: r.base_run_sha256 === run });

// ------------------------------------------------------------------------------------------------- pure logic
test('the newest revision on the CURRENT research run is shown; an older run is stale', () => {
  const rows = [report({ revision: 1 }), report({ id: RID2, revision: 2, created_at: '2026-12-14T16:00:00Z' }), report({ id: 'old', base_run_sha256: RUN2, revision: 3, created_at: '2026-12-13T10:00:00Z' })];
  const shown = D.shownReport(cand, rows);
  assert.equal(shown.id, RID2); assert.equal(shown.current, true);
  const stale = D.shownReport({ ...cand, research_run_sha256: 'e'.repeat(64) }, rows);
  assert.equal(stale.current, false);
  assert.equal(D.shownReport({ ...cand, id: 'other' }, rows), null);
});

test('a draft can be made only when every condition holds, and each refusal says why', () => {
  const cur = withCurrent(report(), RUN), rows = [cur];
  assert.deepEqual(D.transferState(cand, cur, rows, link, 'verified', idn), { ok: true, reason: '' });
  const no = (r, rowsX, l, ph, id, c) => D.transferState(c || cand, r, rowsX || rows, l === undefined ? link : l, ph || 'verified', id || idn);
  assert.match(no(withCurrent(report(), RUN2), [withCurrent(report(), RUN2)]).reason, /stale|earlier research run/);
  assert.match(no(withCurrent(report({ status: 'partial' }), RUN), [withCurrent(report({ status: 'partial' }), RUN)]).reason, /measurements only/);
  assert.match(no(withCurrent(report({ decision: 'verify_further' }), RUN), [withCurrent(report({ decision: 'verify_further' }), RUN)]).reason, /does not recommend/);
  assert.match(no(withCurrent(report({ channel_mode: 'manual_form' }), RUN), [withCurrent(report({ channel_mode: 'manual_form' }), RUN)]).reason, /never submitted/);
  assert.match(no(cur, rows, link, 'researched').reason, /Verify the business yourself/);
  assert.match(no(cur, rows, null).reason, /Verify the business yourself/);
  assert.match(no(cur, rows, link, 'verified', { usable: false }).reason, /could not confirm/);
  assert.match(no(cur, rows, { prospect: { id: 'p1' }, messages: [{ message_type: 'initial' }] }).reason, /already exists/);
  assert.match(no(cur, rows, undefined, 'verified', idn, { ...cand, dismissed_at: '2026-12-01' }).reason, /not a fit/);
  const newer = withCurrent(report({ id: RID2, revision: 2 }), RUN);
  assert.match(no(cur, [cur, newer]).reason, /newer revision/);
  assert.match(no(null, []).reason, /no deep report/i);
  const noMsg = withCurrent({ ...report(), report: { ...report().report, s19_suggested_message: null } }, RUN);
  assert.match(no(noMsg, [noMsg]).reason, /no suggested message/);
});

test('the report view tolerates missing and hostile content', () => {
  const v = D.reportView({ report: { s01_executive_summary: 'x'.repeat(5000), s11_findings: 'oops', s13_recommended_services: [null, 5, { title: '<img src=x onerror=1>' }] } });
  assert.equal(v.summary.length, 800); assert.deepEqual(v.findings.confirmed, []); assert.equal(v.opportunities.length, 3); assert.equal(v.message, null);
  assert.equal(D.reportView(null).decision, '');
  assert.deepEqual(D.evidenceRows({ evidence: 'bad' }), []);
  const ev = D.evidenceRows({ evidence: [{ id: 'E1', source_url: 'not a url', observation: 'ok' }] });
  assert.equal(ev[0].source, '');
});

test('budget summary adds reservations in full, counts uncertain calls', () => {
  const b = D.budgetSummary([{ mode: 'pilot', daily_limit: 5, monthly_budget_micro: 10000000, per_business_micro: 200000 }], [{ status: 'settled', amount_micro: 30000 }, { status: 'uncertain', amount_micro: 117300 }, { status: 'released', amount_micro: 99999 }, { status: 'reserved', amount_micro: 27025 }], 2);
  assert.equal(b.used, 174325); assert.equal(b.uncertainCount, 1); assert.equal(b.uncertainMicro, 117300); assert.equal(b.mode, 'pilot'); assert.equal(b.claims24, 2);
  assert.equal(D.budgetSummary([], [], 0).mode, 'off');
  assert.equal(D.usd(174325), '$0.174'); assert.equal(D.usd(10000000), '$10.00'); assert.equal(D.usd('x'), '—');
});

test('transfer validation needs real hashes, ids and the confirmation box', () => {
  const ok = { reportId: RID, reportSha256: REP, runSha256: RUN, confirmed: true };
  assert.equal(D.validateTransfer(ok).ok, true);
  for (const bad of [{ ...ok, reportId: 'x' }, { ...ok, reportSha256: 'short' }, { ...ok, runSha256: '' }, { ...ok, confirmed: false }, null]) assert.equal(D.validateTransfer(bad).ok, false);
});

// ------------------------------------------------------------------------------------------------- the one database call
function fake(answer) {
  const calls = [];
  const actions = A.makeDiscoveryActions({ rpc: async (name, args) => { calls.push({ name, args: JSON.parse(JSON.stringify(args)) }); const a = answer(name, args); if (a instanceof Error) throw a; return { data: a, error: null }; }, afterWrite: () => {} });
  return { actions, calls };
}
const goodInput = () => ({ reportId: RID, reportSha256: REP, runSha256: RUN, confirmed: true, subject: MSG.subject, body: MSG.body });

test('the draft call sends the exact report and run hashes and nothing else', async () => {
  const f = fake(() => ({ ok: true, result: 'created', findings_result: { result: 'created' }, draft_result: { result: 'created', id: 'm1' } }));
  const out = await f.actions.draftFromDeepReport(CID, goodInput());
  assert.equal(out.ok, true);
  assert.deepEqual(f.calls.map((c) => c.name), ['admin_draft_from_deep_report']);
  assert.deepEqual(Object.keys(f.calls[0].args).sort(), ['p_body', 'p_candidate_id', 'p_report_id', 'p_report_sha256', 'p_run_sha256', 'p_subject']);
  assert.equal(f.calls[0].args.p_run_sha256, RUN); assert.equal(f.calls[0].args.p_report_sha256, REP);
});

test('without the confirmation box, a bad id or a bad draft, no database call is made', async () => {
  const f = fake(() => ({ ok: true }));
  await assert.rejects(f.actions.draftFromDeepReport(CID, { ...goodInput(), confirmed: false }), /Tick the box/);
  await assert.rejects(f.actions.draftFromDeepReport('nope', goodInput()));
  await assert.rejects(f.actions.draftFromDeepReport(CID, { ...goodInput(), body: 'too short' }));
  assert.equal(f.calls.length, 0);
});

test('a refusal from the database is shown in plain English and a changed report asks for a refresh', async () => {
  for (const [reason, re, stale] of [['report_changed', /changed after you opened it/, true], ['newer_report_exists', /newer version/, true], ['research_changed', /./, true], ['manual_channel_no_draft', /contact form is never submitted/, false], ['report_does_not_recommend_outreach', /does not recommend/, false]]) {
    const f = fake(() => ({ ok: false, result: 'refused', reason }));
    const out = await f.actions.draftFromDeepReport(CID, goodInput());
    assert.equal(out.ok, false); assert.match(out.message, re); assert.equal(!!out.stale, stale, reason);
  }
});

// ------------------------------------------------------------------------------------------------- the rendered screens
const FORBIDDEN_ATTR = /^(on.+|style|src|srcdoc|action|formaction|srcset)$/i;
function pageIsSafe() {
  assert.deepEqual(doc.cspViolations, []);
  for (const el of doc.body.descendants()) for (const k of el.attributes.keys()) assert.doesNotMatch(k, FORBIDDEN_ATTR);
  assert.equal(doc.body.querySelectorAll('a').length, 0, 'no links are built from report text');
}
const ctxFor = (reports, over) => ({ deep: { available: true, reports, jobs: [{ candidate_id: CID, base_run_sha256: RUN, status: 'done', attempts: 1 }], overview: { available: true, settings: [{ mode: 'pilot', daily_limit: 5, monthly_budget_micro: 10000000, per_business_micro: 200000 }], budget: [], claims24: 1 } }, flash() {}, reload() {}, sessionExpired() {}, ...(over || {}) });
const mount = (c, ctx, opts) => { view.deepPanels(c, ctx, opts || { link, phase: 'verified', identity: idn }).forEach((p) => doc.body.appendChild(p)); };
const text = () => doc.body.textContent;
const button = (re) => doc.body.querySelectorAll('button').find((b) => re.test(b.textContent));

test('a current ready report shows the decision, findings, internal pricing and a draft button', () => {
  mount(cand, ctxFor([report()]));
  assert.match(text(), /Pursue/); assert.match(text(), /Current/); assert.match(text(), /Confirmed \(seen or measured\) \(1\)/);
  assert.match(text(), /Internal planning guidance only: \$75 an hour, 25% deposit/); assert.match(text(), /E1/);
  assert.match(text(), /Stage 1 said something is missing that this deeper read found/);
  assert.ok(button(/Create a draft from this report/));
  pageIsSafe();
});

test('Step 880-A: a stored report whose footer field says the sending layer adds it never reaches any deep-research screen or draft dialog', async () => {
  const OLD = 'The compliance footer is added later by the sending layer. Opt-out instructions will be appended when sent.';
  const r = report(); r.report.s19_suggested_message = { ...r.report.s19_suggested_message, footer: OLD, compliance_footer: OLD, notes: OLD };
  const v = D.reportView(withCurrent(r, RUN));
  assert.doesNotMatch(JSON.stringify(v), /sending layer|added later|appended when sent/, 'the view model drops the stored footer text');
  mount(cand, ctxFor([r]));
  assert.doesNotMatch(text(), /sending layer|added later|appended when sent/i);
  assert.match(text(), /the verified compliance footer is added for you, by the database, when a draft is saved/, 'the screen says what is true: the database adds the footer when the draft is saved');
  pageIsSafe();
  button(/Create a draft from this report/).click();
  const dlg = doc.body.textContent;
  assert.doesNotMatch(dlg, /sending layer|added later|appended when sent/i);
});

test('a stale report is flagged and offers no draft button', () => {
  mount({ ...cand, research_run_sha256: RUN2 }, ctxFor([report()]));
  assert.match(text(), /STALE/); assert.match(text(), /No draft can be made from this report yet/);
  assert.equal(button(/Create a draft/), undefined);
});

test('a form-only business is manual: no draft button', () => {
  mount(cand, ctxFor([report({ channel_mode: 'manual_form' })]));
  assert.equal(button(/Create a draft/), undefined); assert.match(text(), /never submitted/);
});

test('before the migration is applied the screen says so and does nothing', () => {
  mount(cand, { deep: { available: false, reports: [], jobs: [], overview: { available: false } } });
  assert.match(text(), /Not installed yet/); assert.equal(doc.body.querySelectorAll('button').length, 0);
  assert.equal(view.deepPanels(cand, {}, {}).length, 0);
});

test('hostile report text is shown as text and never becomes markup', () => {
  const r = report(); r.report.s01_executive_summary = '<script>alert(1)</script><img src=x onerror=alert(1)>'; r.evidence[0].observation = '<b>bold</b> javascript:alert(1)'; r.report.s10_contact_channels.pages = ['javascript:alert(1)', 'https://example.test/contact'];
  mount(cand, ctxFor([r]));
  assert.match(text(), /<script>alert\(1\)<\/script>/);
  assert.equal(doc.body.querySelectorAll('script').length, 0); assert.equal(doc.body.querySelectorAll('img').length, 0);
  pageIsSafe();
  assert.deepEqual(view.deepPrefill(cand, { deep: { available: true, reports: [r] } }), { sourceUrl: 'https://example.test/contact' });
});

test('deep contact prefill is offered only for a current report with exactly one e-mail page', () => {
  const r2 = report(); r2.report.s10_contact_channels.pages = ['https://a.test/x', 'https://a.test/y'];
  assert.equal(view.deepPrefill(cand, { deep: { available: true, reports: [r2] } }), null);
  assert.equal(view.deepPrefill({ ...cand, research_run_sha256: RUN2 }, { deep: { available: true, reports: [report()] } }), null);
  assert.equal(view.deepPrefill(cand, { deep: { available: false, reports: [] } }), null);
  const r3 = report(); r3.report.s10_contact_channels.kinds = ['form']; assert.equal(view.deepPrefill(cand, { deep: { available: true, reports: [r3] } }), null);
});

test('the draft dialog prefills the suggestion, stays disabled until confirmed, and saves the exact hashes', async () => {
  const calls = [];
  const live = await load('discoveryActionsLive.js');
  const orig = live.review.draftFromDeepReport;
  live.review.draftFromDeepReport = async (id, input) => { calls.push({ id, input }); return { ok: true, message: 'ok' }; };
  try {
    mount(cand, ctxFor([report()]));
    button(/Create a draft from this report/).click();
    const dlg = doc.body.querySelector('.cc-modal');
    const subject = dlg.querySelector('#cc-dd-subject'), body = dlg.querySelector('#cc-dd-body'), confirm = dlg.querySelector('#cc-dd-confirm');
    assert.equal(subject.value, MSG.subject); assert.equal(body.value, MSG.body); assert.equal(confirm.checked, false, 'never ticked for the owner');
    const save = dlg.querySelectorAll('button').find((b) => b.textContent === 'Save as draft');
    assert.equal(save.disabled, true);
    confirm.checked = true; confirm.dispatch('change');
    assert.equal(save.disabled, false);
    save.click(); await new Promise((r) => setTimeout(r, 10));
    assert.equal(calls.length, 1); assert.equal(calls[0].input.reportSha256, REP); assert.equal(calls[0].input.runSha256, RUN); assert.equal(calls[0].input.reportId, RID);
    assert.match(dlg.textContent, /NOT approved|not approved|unapproved|UNAPPROVED/i);
  } finally { live.review.draftFromDeepReport = orig; }
});

test('the list summary shows mode, use and spend, and says so when switched off', () => {
  doc.body.appendChild(view.deepSummaryPanel({ available: true, settings: [{ mode: 'off', daily_limit: 5, monthly_budget_micro: 10000000 }], budget: [{ status: 'uncertain', amount_micro: 117300 }], claims24: 0 }));
  assert.match(text(), /switched off/); assert.match(text(), /Off/); assert.match(text(), /0 of 5/); assert.match(text(), /\$0\.117/);
});

// ------------------------------------------------------------------------------------------------- static guarantees
const code = (f) => fs.readFileSync(path.join(JS_DIR, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
test('the deep screens read only, never build HTML, and cannot approve, schedule or send', () => {
  for (const f of ['views/discoveryDeep.js', 'utilities/deepReport.js']) {
    const src = code(f);
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function|localStorage|sessionStorage|\.from\(|\.insert\(|\.update\(|\.upsert\(|\.delete\(|fetch\(|\.rpc\(|mailto:|<a\b/, f);
    assert.doesNotMatch(src, /approve_outreach|set_sending|schedule_|n8n|sendEmail|submit_form|promote_discovery|admin_verify/i, f);
  }
  const api = code('api.js');
  assert.match(api, /sb\.from\('deep_reports'\)\.select\(/); assert.doesNotMatch(api, /deep_[a-z_]+'\)\s*\.(insert|update|upsert|delete)/);
  assert.equal(((fs.readFileSync(path.join(JS_DIR, 'discoveryActions.js'), 'utf8')).match(/admin_draft_from_deep_report/g) || []).length >= 2, true);
});
