// Step 854: browser-based review (verify a discovered business, write its first message, mark it "not a fit").
// Plain Node tests: no network, no DOM, no database. Every call to the server is a fake function inside the test.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { JS_DIR, load } from './helpers.mjs';

const R = await load('utilities/review.js');
const A = await load('discoveryActions.js');
const D = await load('utilities/discovery.js');
const read = (rel) => fs.readFileSync(JS_DIR + rel, 'utf8');
const code = (rel) => read(rel).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
const allJs = (dir = '') => fs.readdirSync(path.join(JS_DIR, dir), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? (e.name === 'vendor' ? [] : allJs(path.join(dir, e.name))) : e.name.endsWith('.js') ? [path.join(dir, e.name)] : []);

const ID = '11111111-2222-4333-8444-555555555555';
const GOOD = { email: 'Owner@Alpha-Plumbing.com', sourceUrl: 'https://alpha-plumbing.com/contact', evidenceUrl: 'https://rosscountyohio.test/licences/alpha', facts: 'Own site is current; the address matches the county listing; still operating.', attested: true };

// ------------------------------------------------------------------------------------------------- validation (fast feedback)
test('the verification form accepts a complete, checked entry and normalises the address', () => {
  const r = R.validateVerification(GOOD);
  assert.equal(r.ok, true);
  assert.equal(r.values.email, 'owner@alpha-plumbing.com');
});

test('the verification form refuses each missing or wrong part, with a reason for that field', () => {
  const bad = (patch) => R.validateVerification({ ...GOOD, ...patch });
  assert.ok(bad({ email: 'not an address' }).errors.email);
  assert.ok(bad({ email: 'a..b@x.com' }).errors.email);
  assert.ok(bad({ sourceUrl: 'http://alpha-plumbing.com/contact' }).errors.sourceUrl, 'https only');
  assert.ok(bad({ sourceUrl: 'https://docs.overturemaps.org/guides/places' }).errors.sourceUrl, 'the dataset is not a source page');
  assert.ok(bad({ evidenceUrl: 'https://bucket.s3.amazonaws.com/x' }).errors.evidenceUrl, 'the dataset host is not independent evidence');
  assert.ok(bad({ evidenceUrl: '' }).errors.evidenceUrl);
  assert.ok(bad({ facts: 'looks fine' }).errors.facts, 'too short');
  assert.ok(bad({ facts: 'x'.repeat(2001) }).errors.facts, 'too long');
  assert.ok(bad({ attested: false }).errors.attested, 'the attestation is required');
});

test('the draft form mirrors the database: length, one-line subject, no template text', () => {
  const body = 'Hello,\n\nI looked at your website and noticed booking is by phone only. A small request form could help.\n\nMike';
  assert.equal(R.validateDraft({ subject: 'A quick idea for Alpha', body }).ok, true);
  assert.ok(R.validateDraft({ subject: 'Hi', body }).errors.subject);
  assert.ok(R.validateDraft({ subject: 'Hello {{name}}', body }).errors.subject);
  assert.ok(R.validateDraft({ subject: 'A quick idea\nfor Alpha', body }).errors.subject);
  assert.ok(R.validateDraft({ subject: 'A quick idea for Alpha', body: 'too short' }).errors.body);
  for (const tpl of ['Hi {{first_name}}, ' + body, body + ' [[x]]', body + ' undefined', body + ' NaN', body + ' ${x}', body + ' {name}', body + ' [object Object]', body + ' __NAME__']) {
    assert.ok(R.validateDraft({ subject: 'A quick idea for Alpha', body: tpl }).errors.body, 'template text must be refused: ' + tpl.slice(-14));
  }
  assert.equal(R.validateDraft({ subject: 'A quick idea for Alpha', body: body + '\r\nBest' }).ok, true, 'Windows line endings are fine');
  assert.ok(R.validateDraft({ subject: 'A quick idea for Alpha', body: body + '\u0000' }).errors.body, 'control characters are refused');
});

// ------------------------------------------------------------------------------------------------- what the database says
test('every refusal the database can give is shown in plain English; an unknown one is still shown, never hidden', () => {
  const codes = ['attestation_required', 'already_in_crm', 'candidate_dismissed', 'crm_status_possible_duplicate', 'crm_status_suppressed', 'duplicate_contact_email', 'duplicate_website_domain', 'suppressed_email', 'suppressed_domain',
    'ambiguous_name_city_match', 'source_url_must_not_be_dataset_host', 'identity_not_confirmed', 'research_outdated', 'not_in_crm_yet_run_intake_first', 'invalid_body', 'initial_message_exists', 'do_not_contact', 'subject_and_body_required'];
  for (const c of codes) { const t = R.refusalText(c); assert.ok(t.length > 20 && !t.includes('_'), c + ' -> ' + t); }
  assert.match(R.refusalText('something_new_and_odd'), /something new and odd/);
  assert.match(R.refusalText(''), /Nothing was changed/);
});

test('outcomes: verify and dismiss', () => {
  assert.deepEqual({ ok: R.outcomeOf('verify', { ok: true, result: 'created', reason: 'ok', id: ID }).ok, kind: R.outcomeOf('verify', { result: 'created' }).kind }, { ok: true, kind: 'created' });
  assert.equal(R.outcomeOf('verify', { ok: true, result: 'already_exists', reason: 'overture_id_already_imported' }).ok, true);
  const refused = R.outcomeOf('verify', { ok: false, result: 'refused', reason: 'duplicate_contact_email' });
  assert.equal(refused.ok, false);
  assert.match(refused.message, /already has this contact address/);
  assert.equal(R.outcomeOf('verify', { result: 'needs_human_review', reason: 'ambiguous_name_city_match' }).ok, false, 'a human-review result is never treated as success');
  assert.equal(R.outcomeOf('verify', null).ok, false, 'no answer is never success');
  assert.equal(R.outcomeOf('dismiss', { ok: true, result: 'created', reason: 'dismissed' }).ok, true);
});

test('outcomes: a draft counts only when the draft itself was created; attached research is reported honestly', () => {
  const created = R.outcomeOf('draft', { result: 'created', findings_result: { result: 'created' }, draft_result: { result: 'created', id: 'm1' } });
  assert.equal(created.ok, true);
  assert.equal(created.findingsAttached, true);
  assert.match(created.message, /NOT approved/);
  // the database reports "created" overall even when only the research was attached and the draft was refused: this must NOT look like success
  const half = R.outcomeOf('draft', { result: 'created', findings_result: { result: 'created' }, draft_result: { result: 'refused', reason: 'invalid_body' } });
  assert.equal(half.ok, false);
  assert.equal(half.findingsAttached, true);
  assert.match(half.message, /research was attached/);
  assert.match(half.message, /message is not acceptable/);
  assert.equal(R.outcomeOf('draft', { result: 'refused', reason: 'identity_not_confirmed' }).ok, false);
  assert.equal(R.outcomeOf('draft', { result: 'created', draft_result: { result: 'already_exists', reason: 'initial_message_exists' } }).ok, true);
  assert.equal(R.outcomeOf('draft', { result: 'created', draft_result: null }).ok, false, 'no draft result is never success');
});

// ------------------------------------------------------------------------------------------------- the suggested message
const finding = (o) => ({ id: 'f', run_sha256: 'a'.repeat(64), check_id: 'no_contact_form', category: 'lead_capture', title: 'T', status: 'confirmed', confidence: 'high', observation: 'The pages read have no booking form or link.', evidence_source_url: 'https://alpha-plumbing.com/', evidence_snippet: 'Call us to book', observed_at: '2026-12-01T00:00:00Z', recommended_solution: 'Add a simple online booking request form.', impact_note: 'Visitors can ask for a time without phoning.', service: 'Web design & development', weight: 80, is_primary: true, created_at: '2026-12-01T00:00:00Z', ...o });

test('the suggestion is built only from the confirmed finding and passes the draft rules', () => {
  const s = R.suggestDraft({ name: 'Alpha Plumbing LLC', city: 'Chillicothe' }, [finding({})]);
  assert.equal(s.state, 'ready');
  assert.match(s.subject, /Alpha Plumbing LLC/);
  assert.match(s.body, /no booking form or link/);
  assert.match(s.body, /online booking request form/);
  assert.equal(R.validateDraft({ subject: s.subject, body: s.body }).ok, true);
  assert.equal(s.basis.source, 'https://alpha-plumbing.com/');
  assert.ok(!/\$|price|guarantee|rank|revenue|% /i.test(s.body), 'no price, promise or invented number');
  assert.ok(!/unsubscribe|opt.?out/i.test(s.body), 'the compliance footer is added by the sending layer, not written here');
});

test('no confirmed finding means no invented claim: a placeholder the owner must fill, which cannot be saved as it stands', () => {
  for (const rows of [[], [finding({ status: 'potential', is_primary: false })], [finding({ check_id: 'legacy_markup', category: 'design_mobile', title: 'Old markup' })], [finding({ confidence: 'low', weight: 30 })]]) {
    const s = R.suggestDraft({ name: 'Alpha', city: 'Chillicothe' }, rows);
    assert.equal(s.state, 'no_opportunity');
    assert.equal(s.basis, null);
    assert.match(s.body, /\[Write one specific thing/);
    assert.equal(R.validateDraft({ subject: s.subject, body: s.body }).ok, false, 'the "[Write ...]" line is not silently saved');
  }
});

test('a security observation is never put in an email', () => {
  const sec = finding({ category: 'security', service: 'Cybersecurity assessment', observation: 'Security headers are missing.', recommended_solution: 'Add headers.', weight: 90 });
  assert.equal(R.suggestDraft({ name: 'Alpha', city: 'Chillicothe' }, [sec]).state, 'no_opportunity');
  const both = R.suggestDraft({ name: 'Alpha', city: 'Chillicothe' }, [sec, finding({ id: 'g', check_id: 'title_missing', category: 'seo', is_primary: false, weight: 55, observation: 'The site has no contact form.' })]);
  assert.equal(both.state, 'ready');
  assert.ok(!/security|header/i.test(both.body));
  assert.match(both.body, /no contact form/);
});

test('text taken from a web page cannot put template-looking or control text into a draft', () => {
  const evil = finding({ observation: 'It says {{first_name}} \u0000 and undefined [object Object] on the page.', recommended_solution: 'Fix ${it}.' });
  const s = R.suggestDraft({ name: 'Acme {{x}} Co', city: 'Chillicothe' }, [evil]);
  assert.equal(R.validateDraft({ subject: s.subject, body: s.body }).ok, true, s.subject + ' | ' + s.body);
});

test('where the contact address came from is read from what intake recorded', () => {
  const notes = 'imported_by=intake_prospect(v1)\noverture_release=2026-10-15.0\ncontact_email_source_url=https://alpha-plumbing.com/contact\nverified_by=owner@example.test\nverified_at=2026-12-08T16:00:00Z\nnormalized_domain=alpha-plumbing.com';
  assert.deepEqual(R.contactSourceOf(notes), { sourceUrl: 'https://alpha-plumbing.com/contact', verifiedBy: 'owner@example.test', verifiedAt: '2026-12-08T16:00:00Z', release: '2026-10-15.0' });
  assert.equal(R.contactSourceOf('contact_email_source_url=javascript:alert(1)').sourceUrl, null);
  assert.equal(R.contactSourceOf(null).sourceUrl, null);
});

// ------------------------------------------------------------------------------------------------- the three database calls
function fake(answer) {
  const calls = []; let cleared = 0;
  const actions = A.makeDiscoveryActions({ rpc: async (name, args) => { calls.push({ name, args: JSON.parse(JSON.stringify(args)) }); const a = answer(name, args); if (a instanceof Error) throw a; return a; }, afterWrite: () => { cleared++; } });
  return { actions, calls, cleared: () => cleared };
}

test('the write allow-list is exactly five functions, and none of them can approve, send or change a message', () => {
  assert.deepEqual([...A.ALLOWED_RPCS], ['admin_verify_candidate', 'admin_draft_for_candidate', 'admin_dismiss_candidate', 'admin_record_manual_contact', 'admin_draft_from_deep_report']);   // Step 877 added the last
  assert.ok(Object.isFrozen(A.ALLOWED_RPCS));
  const src = code('discoveryActions.js');
  assert.equal((src.match(/\bcall\(\s*'/g) || []).length, 5, 'exactly five call sites');
  assert.doesNotMatch(src, /approve_outreach|reject_outreach|edit_outreach|set_sending_control|revoke_outreach|resolve_stale|get_sending|\.from\(|\.insert\(|\.update\(|\.upsert\(|\.delete\(|fetch\(|XMLHttpRequest/);
});

test('verify sends only what the owner typed; who verified, when, and the run are decided by the database', async () => {
  const t = fake(() => ({ data: { ok: true, result: 'created', reason: 'ok', id: ID }, error: null }));
  const o = await t.actions.verify(ID, GOOD);
  assert.equal(o.ok, true);
  assert.deepEqual(t.calls.map((c) => c.name), ['admin_verify_candidate']);
  assert.deepEqual(Object.keys(t.calls[0].args).sort(), ['p_attested', 'p_candidate_id', 'p_contact_email', 'p_contact_source_url', 'p_evidence_url', 'p_verified_facts']);
  assert.equal(t.calls[0].args.p_contact_email, 'owner@alpha-plumbing.com');
  assert.equal(t.calls[0].args.p_attested, true);
  assert.equal(t.cleared(), 1, 'the cache is cleared after a write');
});

test('bad input never reaches the server', async () => {
  const t = fake(() => ({ data: { result: 'created' }, error: null }));
  await assert.rejects(() => t.actions.verify('not-a-uuid', GOOD), /not valid/);
  await assert.rejects(() => t.actions.verify(ID, { ...GOOD, attested: false }), /Tick the box/);
  await assert.rejects(() => t.actions.verify(ID, { ...GOOD, email: 'nope' }), /contact address/);
  await assert.rejects(() => t.actions.draft(ID, { subject: 'Hi', body: 'x' }), /subject/);
  await assert.rejects(() => t.actions.draft(ID, { subject: 'A quick idea for Alpha', body: 'Hello {{name}} ' + 'x'.repeat(80) }), /template text/);
  await assert.rejects(() => t.actions.dismiss(ID, 'x'.repeat(301), false), /too long/);
  assert.equal(t.calls.length, 0);
  assert.equal(t.cleared(), 0);
});

test('a refusal from the database is an outcome (shown, nothing changed), not a crash', async () => {
  const t = fake(() => ({ data: { ok: false, result: 'refused', reason: 'crm_status_suppressed' }, error: null }));
  const o = await t.actions.verify(ID, GOOD);
  assert.equal(o.ok, false);
  assert.match(o.message, /suppression list/);
});

test('draft sends the subject and body only: the run hash and the prospect are decided by the database', async () => {
  const t = fake(() => ({ data: { result: 'created', findings_result: { result: 'created' }, draft_result: { result: 'created' } }, error: null }));
  const RUN = 'ab'.repeat(32);
  const o = await t.actions.draft(ID, { subject: 'A quick idea for Alpha', body: 'Hello,\n\nI noticed that booking is by phone only on your website. A form could help.\n\nMike', runSha256: RUN });
  assert.equal(o.ok, true);
  assert.deepEqual(Object.keys(t.calls[0].args).sort(), ['p_body', 'p_candidate_id', 'p_expected_run_sha256', 'p_subject']);
  assert.equal(t.calls[0].args.p_expected_run_sha256, RUN);
});

test('a draft without the research run that was on screen never reaches the server (Step 865)', async () => {
  const t = fake(() => ({ data: {}, error: null }));
  const body = 'Hello,\n\nI noticed that booking is by phone only on your website. A form could help.\n\nMike';
  for (const run of [undefined, '', 'nope', 'AB'.repeat(10), 'zz'.repeat(32)]) {
    await assert.rejects(() => t.actions.draft(ID, { subject: 'A quick idea for Alpha', body, runSha256: run }), /research run|Refresh/);
  }
  assert.equal(t.calls.length, 0);
});

test('a re-run of the research is shown as a stale screen, not a success (Step 865)', async () => {
  const t = fake(() => ({ data: { ok: false, result: 'refused', reason: 'research_changed' }, error: null }));
  const o = await t.actions.draft(ID, { subject: 'A quick idea for Alpha', body: 'Hello,\n\nI noticed that booking is by phone only on your website. A form could help.\n\nMike', runSha256: 'ab'.repeat(32) });
  assert.equal(o.ok, false);
  assert.equal(o.stale, true);
  assert.match(o.message, /re-run/);
});

test('dismiss and restore', async () => {
  const t = fake(() => ({ data: { ok: true, result: 'created', reason: 'dismissed' }, error: null }));
  await t.actions.dismiss(ID, '  closed  ', false);
  await t.actions.dismiss(ID, '', true);
  assert.deepEqual(t.calls.map((c) => c.args.p_undo), [false, true]);
  assert.equal(t.calls[0].args.p_reason, 'closed');
  assert.equal(t.calls[1].args.p_reason, null);
});

test('server problems become plain messages: signed out, not an admin, migration not applied, offline', async () => {
  const err = (e) => fake(() => ({ data: null, error: e }));
  await assert.rejects(() => err({ status: 401, message: 'JWT expired' }).actions.dismiss(ID, '', false), (e) => e.authExpired === true);
  await assert.rejects(() => err({ code: '42501', message: 'not authorized' }).actions.dismiss(ID, '', false), /not authorized/);
  await assert.rejects(() => err({ code: 'PGRST202', message: 'no function' }).actions.dismiss(ID, '', false), /migration/);
  await assert.rejects(() => fake(() => new Error('network')).actions.dismiss(ID, '', false), /Could not reach the server/);
  const t = err({ code: '42501', message: 'x' });
  await assert.rejects(() => t.actions.dismiss(ID, '', false));
  assert.equal(t.cleared(), 0, 'a failed write does not pretend the data changed');
});

// ------------------------------------------------------------------------------------------------- the list: "not a fit"
test('a dismissed business leaves the to-verify list, but a business already in the CRM stays in the CRM', () => {
  const c = { id: '1', name: 'A', city: 'X', domain: 'a.example', category_group: 'auto', region_label: 'r', research_status: 'done', crm_status: 'clear', identity_strength: 'basic' };
  assert.equal(D.stageOf(c), 'awaiting_verification');
  assert.equal(D.stageOf({ ...c, dismissed_at: '2026-12-08T00:00:00Z' }), 'dismissed');
  assert.equal(D.isAwaitingVerification({ ...c, dismissed_at: '2026-12-08T00:00:00Z' }), false);
  assert.equal(D.stageOf({ ...c, dismissed_at: '2026-12-08T00:00:00Z', prospect_id: 'p' }), 'in_crm');
  assert.equal(D.stageOf({ ...c, dismissed_at: '2026-12-08T00:00:00Z', crm_status: 'suppressed' }), 'dismissed');
  assert.ok(D.STAGES.includes('dismissed') && D.STAGE_TEXT.dismissed.label);
});

// ------------------------------------------------------------------------------------------------- static guarantees
test('the existing approval write list is untouched, and only the intended files can call the database', () => {
  const actions = read('actions.js');
  assert.match(actions, /const ALLOWED_RPCS = Object\.freeze\(\[\s*'approve_outreach_message',\s*'reject_outreach_message',\s*'edit_outreach_draft'\s*\]\);/);
  const rpcFiles = allJs().filter((f) => /\.rpc\(/.test(code(f))).sort();
  assert.deepEqual(rpcFiles, ['actions.js', 'communicationActionsLive.js', 'complianceCheck.js', 'discoveryActionsLive.js', 'mailboxArchive.js', 'router.js', 'sendingStatus.js'].sort());   // Step 880-B added the read-only mailboxArchive.js; Step 876-A added communicationActionsLive.js; Step 880-A added the read-only complianceCheck.js
  assert.match(code('communicationActionsLive.js'), /rpc: \(name, args\) => sb\.rpc\(name, args\)/);
  assert.match(code('discoveryActionsLive.js'), /rpc: \(name, args\) => sb\.rpc\(name, args\)/);
});

test('the new screens write nothing directly and never build HTML from text', () => {
  for (const f of ['views/discoveryReview.js', 'views/discoveryDetail.js', 'views/discovery.js', 'views/discoveryDeep.js', 'utilities/deepReport.js', 'utilities/review.js', 'discoveryActions.js']) {
    const src = code(f);
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function|localStorage|sessionStorage|\.from\(\s*['"]|\.insert\(|\.update\(|\.upsert\(|\.delete\(|fetch\(|mailto:/, f);
    assert.doesNotMatch(src, /\.rpc\(/, f + ' must go through discoveryActions.js');
  }
  const review = code('views/discoveryReview.js');
  assert.doesNotMatch(review, /approveMessage|approve_outreach|actions\.js|sendEmail|schedule_|n8n|set_sending/i, 'the review screen cannot approve, schedule or send');
  assert.match(read('views/discoveryReview.js'), /Nothing is approved, scheduled or sent from this screen/);
});

test('the new files parse', async () => {
  const { execFileSync } = await import('node:child_process');
  for (const f of ['discoveryActions.js', 'discoveryActionsLive.js', 'views/discoveryReview.js', 'views/discoveryDetail.js', 'views/queue.js', 'utilities/review.js', 'utilities/discovery.js', 'api.js']) {
    execFileSync(process.execPath, ['--check', JS_DIR + f], { stdio: 'pipe' });
  }
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Step 865: lead-finding rule, internal brief, stored-evidence prefill, dismissed businesses on the Operations list
import * as B from '../js/utilities/brief.js';

test('only a confirmed, small-scope, non-security finding leads a first email (the research engine\'s own rule)', () => {
  assert.equal(B.leadFinding([finding({})]).check_id, 'no_contact_form');
  assert.equal(B.leadFinding([finding({ status: 'potential' })]), null, 'potential never leads');
  assert.equal(B.leadFinding([finding({ check_id: 'legacy_markup' })]), null, 'a larger project never leads');
  assert.equal(B.leadFinding([finding({ check_id: 'https_not_used', category: 'security', service: 'Cybersecurity assessment', weight: 90 })]), null, 'security never leads');
  assert.equal(B.leadFinding([finding({ confidence: 'low', weight: 40 })]), null, 'below the minimum score (40 x 0.5 = 20 < 25)');
  assert.equal(B.leadFinding([finding({ check_id: 'title_missing', category: 'seo', weight: 55 }), finding({ weight: 80 })]).check_id, 'no_contact_form', 'highest score wins');
});

test('the brief: ready has service, deliverables, internal range and reasoning, and keeps confirmed / potential / unknown apart', () => {
  const rows = [finding({}), finding({ id: 'p', check_id: 'no_analytics', category: 'automation', status: 'potential', confidence: 'low', title: 'No analytics', weight: 30 }), finding({ id: 'u', check_id: 'psi_performance', status: 'unknown', title: 'Not measured', weight: 0 })];
  const b = B.briefOf(rows);
  assert.equal(b.state, 'ready');
  assert.equal(b.confirmed.length, 1); assert.equal(b.potential.length, 1); assert.equal(b.unknown.length, 1);
  assert.equal(b.price.text, '$150–$500');
  assert.equal(b.price.internalOnly, true);
  assert.match(b.price.hours, /2–7 hours at \$75\/hour/);
  assert.ok(b.deliverables.length >= 2 && b.reasoning.length === 3);
  assert.match(b.reminder, /never a quote/);
});

test('the brief: no confirmed small fix means HOLD with no email, and a larger project is listed but never leads', () => {
  const b = B.briefOf([finding({ check_id: 'no_online_booking', category: 'lead_capture', service: 'Custom web applications', title: 'No online booking' })]);
  assert.equal(b.state, 'hold');
  assert.equal(b.largerProjects.length, 1);
  assert.equal(b.largerProjects[0].range, '$2,500+');
  assert.match(b.reason, /no first email is suggested/);
  assert.equal(B.briefOf([]).state, 'no_research');
});

test('a price never appears in a suggested message', () => {
  const s = R.suggestDraft({ name: 'Alpha', city: 'Chillicothe' }, [finding({})]);
  assert.ok(!/\$\s?\d|\b\d+\s?(dollars|per hour|\/hour|hours?)\b/i.test(s.subject + ' ' + s.body));
});

test('security findings are counted as held back and never listed as an opportunity or a lead', () => {
  const b = B.briefOf([finding({ check_id: 'security_headers_missing', category: 'security', service: 'Cybersecurity assessment', weight: 90 })]);
  assert.equal(b.state, 'hold'); assert.equal(b.heldBackSecurity, 1); assert.equal(b.largerProjects.length, 0);
});

const cand = { name: 'Alpha Plumbing LLC', website: 'https://alpha-plumbing.com', address: '12 Main St', city: 'Chillicothe', state: 'OH', postcode: '45601', operating_status: 'open', confidence: 0.92, independent_datasets: ['meta'], research_summary: { identity: { verdict: 'match', name_match: 'heading', city_seen: true } } };
const idOk = { state: 'confirmed', usable: true };
const ch = (o) => ({ type: 'email', source: 'https://alpha-plumbing.com/contact', snippet: '', domain: 'alpha-plumbing.com', ownDomain: true, freeMail: false, roleAddress: true, ...o });

test('evidence prefill: stored facts are shown, the address and the independent page are reported missing, the page is prefilled only when it is unambiguous', () => {
  const e = R.evidenceOf(cand, { known: true, channels: [ch({})] }, idOk);
  assert.equal(e.prefill.sourceUrl, 'https://alpha-plumbing.com/contact');
  const by = Object.fromEntries(e.items.map((i) => [i.key, i]));
  assert.equal(by.name.state, 'stored'); assert.equal(by.address.state, 'stored'); assert.equal(by.identity.state, 'stored');
  assert.equal(by.contact.state, 'stored'); assert.match(by.contact.note, /not stored by design/);
  assert.equal(by.independent.state, 'missing');
  assert.ok(e.missing.includes('Independent evidence page'));
  assert.ok(!/@/.test(JSON.stringify(e)), 'no e-mail address is invented or shown');
});

test('evidence prefill: ambiguous or missing evidence is flagged, never guessed or prefilled', () => {
  const two = R.evidenceOf(cand, { known: true, channels: [ch({}), ch({ source: 'https://alpha-plumbing.com/about' })] }, idOk);
  assert.equal(two.prefill.sourceUrl, ''); assert.equal(two.items.find((i) => i.key === 'contact').state, 'ambiguous');
  const free = R.evidenceOf(cand, { known: true, channels: [ch({ ownDomain: false, freeMail: true })] }, idOk);
  assert.equal(free.prefill.sourceUrl, ''); assert.equal(free.items.find((i) => i.key === 'contact').state, 'ambiguous');
  const dataset = R.evidenceOf(cand, { known: true, channels: [ch({ source: 'https://docs.overturemaps.org/x' })] }, idOk);
  assert.equal(dataset.prefill.sourceUrl, '');
  const formOnly = R.evidenceOf(cand, { known: true, channels: [{ type: 'form', source: 'https://alpha-plumbing.com/contact', ownDomain: true }] }, idOk);
  assert.equal(formOnly.items.find((i) => i.key === 'contact').state, 'missing');
  const none = R.evidenceOf(cand, { known: true, channels: [] }, idOk);
  assert.match(none.items.find((i) => i.key === 'contact').note, /none found. is not .none exists/);
  const untrusted = R.evidenceOf(cand, { known: false, blockedByIdentity: true, channels: [] }, { state: 'untrusted', usable: false, label: 'Website not confirmed' });
  assert.equal(untrusted.prefill.sourceUrl, ''); assert.equal(untrusted.items.find((i) => i.key === 'identity').state, 'ambiguous');
  const sparse = R.evidenceOf({ name: 'X' }, null, null);
  assert.ok(sparse.items.filter((i) => i.state === 'missing').length >= 3);
});

test('the stored-record starting text can never be saved as your own attestation, and nothing ticks the box for you', () => {
  const e = R.evidenceOf(cand, { known: true, channels: [ch({})] }, idOk);
  const base = { email: 'owner@alpha-plumbing.com', sourceUrl: 'https://alpha-plumbing.com/contact', evidenceUrl: 'https://county.example/alpha' };
  const r = R.validateVerification({ ...base, facts: e.summary, attested: true });
  assert.equal(r.ok, false); assert.ok(r.errors.facts);
  assert.equal(R.validateVerification({ ...base, facts: 'I opened the site and the county listing: same address, still open, own business.', attested: false }).ok, false, 'attestation is always yours');
  assert.equal(R.validateVerification({ ...base, facts: 'I opened the site and the county listing: same address, still open, own business.', attested: true }).ok, true);
});

test('a business marked "not a fit" leaves the awaiting-verification list used by the sidebar and Operations', async () => {
  const D = await import('../js/utilities/discovery.js');
  const base = { id: 'c', qualification: 'qualified', crm_status: 'clear', research_status: 'done', prospect_id: null, research_summary: { identity: { verdict: 'match' } } };
  assert.equal(D.isAwaitingVerification(base), true);
  assert.equal(D.isAwaitingVerification({ ...base, dismissed_at: '2026-12-08T00:00:00Z' }), false);
});

test('the Operations read asks for dismissed_at and falls back only on a missing column (42703)', () => {
  const api = fs.readFileSync(path.join(JS_DIR, 'api.js'), 'utf8');
  assert.match(api, /OPS_CANDIDATE_COLUMNS_DISMISS = OPS_CANDIDATE_COLUMNS \+ ',dismissed_at'/);
  assert.match(api, /candError\.code === '42703'/);
});

// the tables in brief.js must match the backend they were taken from (skipped when the backend folder is not beside this repo)
const BE = process.env.STARK_BACKEND_DIR ? path.resolve(process.env.STARK_BACKEND_DIR) : path.resolve(JS_DIR, '../../../stark-tech-backend');
test('the small-fix list and the price ranges match the backend source', { skip: fs.existsSync(path.join(BE, 'research/lib/opportunity.mjs')) ? false : 'backend folder not found (set STARK_BACKEND_DIR)' }, async () => {
  const opp = await import(pathToFileURL(path.join(BE, 'research/lib/opportunity.mjs')).href);
  assert.deepEqual([...B.SMALL_CHECKS].sort(), [...opp.EFFORT.small].sort(), 'SMALL_CHECKS must equal EFFORT.small');
  assert.equal(B.MIN_SCORE, opp.MIN_SCORE);
  const prompt = fs.readFileSync(path.join(BE, 'supabase/functions/stark-ai/prompt.ts'), 'utf8');
  const usd = (n) => '$' + Number(n).toLocaleString('en-US');
  const expect = [[B.PRICING.diagnostic, 'Diagnostic: '], [B.PRICING.ai_response, 'AI Lead & Customer Response System: '], [B.PRICING.audit, 'Website / technology audit: '], [B.PRICING.security, 'Cybersecurity review: ']];
  for (const [p, label] of expect) assert.ok(prompt.includes(label + usd(p.low) + '-' + usd(p.high)), 'prompt.ts range for ' + label);
  assert.ok(prompt.includes('Custom applications: usually $2,500+'));
  assert.ok(prompt.includes('about $75 per hour'));
  assert.equal(B.HOURLY, 75);
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Step 865: recording an e-mail sent by hand
test('which step can be recorded next follows the prospect row, and nothing can be recorded for a blocked or replied prospect', () => {
  const p = (o) => ({ status: 'needs_review', followup_count: 0, first_contact_at: null, replied_at: null, do_not_contact: false, ...o });
  assert.equal(R.nextManualStep(p({})), 'initial');
  assert.equal(R.nextManualStep(p({ status: 'sent', first_contact_at: '2026-12-01T18:00:00Z' })), 'followup_1');
  assert.equal(R.nextManualStep(p({ status: 'followup_1', followup_count: 1, first_contact_at: '2026-12-01T18:00:00Z' })), 'followup_2');
  assert.equal(R.nextManualStep(p({ status: 'followup_2', followup_count: 2 })), null);
  assert.equal(R.nextManualStep(p({ do_not_contact: true })), null);
  assert.equal(R.nextManualStep(p({ status: 'replied' })), null);
  assert.equal(R.nextManualStep(p({ replied_at: '2026-12-05T00:00:00Z', status: 'sent', first_contact_at: 'x' })), null);
  assert.equal(R.nextManualStep(null), null);
});

test('manual-contact form: a real past date, a valid step and a short plain note', () => {
  const ok = R.validateManualContact({ kind: 'followup_1', date: '2026-12-08', note: 'sent from the mailbox' }, '2026-12-08');
  assert.equal(ok.ok, true);
  assert.equal(R.validateManualContact({ kind: 'followup_1', date: '2026-12-09', note: '' }, '2026-12-08').ok, false, 'not in the future');
  assert.equal(R.validateManualContact({ kind: 'followup_1', date: '2024-12-09', note: '' }, '2026-12-08').ok, false, 'not absurdly old');
  assert.equal(R.validateManualContact({ kind: 'followup_1', date: 'tomorrow', note: '' }, '2026-12-08').ok, false);
  assert.equal(R.validateManualContact({ kind: 'delivered', date: '2026-12-08', note: '' }, '2026-12-08').ok, false, 'only the three steps');
  assert.equal(R.validateManualContact({ kind: 'initial', date: '2026-12-08', note: 'x'.repeat(301) }, '2026-12-08').ok, false);
  assert.equal(R.validateManualContact({ kind: 'initial', date: '2026-12-08', note: 'bad\u0001' }, '2026-12-08').ok, false);
});

test('recordManual sends the prospect, the step, the day and the note only; no message id, no delivery claim', async () => {
  const t = fake(() => ({ data: { ok: true, result: 'created', reason: 'recorded' }, error: null }));
  const o = await t.actions.recordManual(ID, { kind: 'followup_1', date: '2026-12-08', note: ' by hand ' }, '2026-12-08');
  assert.equal(o.ok, true);
  assert.deepEqual(t.calls.map((c) => c.name), ['admin_record_manual_contact']);
  assert.deepEqual(Object.keys(t.calls[0].args).sort(), ['p_contacted_on', 'p_kind', 'p_note', 'p_prospect_id']);
  assert.equal(t.calls[0].args.p_note, 'by hand');
  await assert.rejects(() => t.actions.recordManual(ID, { kind: 'followup_1', date: '2027-01-01', note: '' }, '2026-12-08'), /future/);
  assert.equal(t.calls.length, 1, 'a bad date never reaches the server');
});

test('every manual-contact refusal has plain wording', () => {
  for (const r of ['automated_message_pending', 'unapproved_draft_exists_reject_it_first', 'step_out_of_order', 'already_replied', 'date_in_future']) assert.doesNotMatch(R.refusalText(r), /refused this request \(/, r);
});
