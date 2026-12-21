// Step 880-A: the complete message with its compliance footer, shown before you save or approve. No network: the database client is a fake and the
// footer check is answered locally. The real dom.js / modal.js build and open the real dialogs inside a tiny fake DOM.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { JS_DIR } from './helpers.mjs';
import { installFakeDom, resetPage } from './fakeDom.mjs';

const doc = installFakeDom();   // before the app modules are imported
const { load } = await import('./helpers.mjs');
const CC = await load('complianceCheck.js');
const FP = await load('components/footerPreview.js');
const QD = await load('views/queueDialogs.js');
const DD = await load('views/discoveryDeep.js');
const CFG = await load('config.js');
const U = await load('utilities/communication.js');
const R = await load('utilities/review.js');

const tick = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (f) => fs.readFileSync(path.join(JS_DIR, f), 'utf8');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const openDialog = () => doc.body.querySelector('.cc-modal');
const dialogButton = (label) => openDialog().querySelectorAll('button').find((b) => b.textContent === label);

const FOOTER = { version: 2, sha256: 'b'.repeat(64), company: 'Test Co LLC', verified_at: '2026-12-21T12:00:00Z' };
const raw = (over) => ({ ok: true, configured: true, reason: null, footer: { version: 2, sha256: 'b'.repeat(64), company: 'Test Co LLC', verified_at: '2026-12-21T12:00:00Z', text: 'IGNORED' }, message: null, ...(over || {}) });
const msgRaw = (m) => raw({ message: { compliant_as_written: false, check: 'footer_missing', check_text: null, compose_ok: true, compose_reason: null, would_change: true, full_body: 'BODY\n\n--\nFOOTER-TEXT', ...m } });

// ------------------------------------------------------------------------------------------------- 1. the reader
test('normalizeCompliance keeps only small, checked fields and never trusts the shape', () => {
  assert.equal(CC.normalizeCompliance(null).available, false);
  assert.equal(CC.normalizeCompliance({ configured: 'yes' }).reason, 'unreadable');
  const a = CC.normalizeCompliance(raw());
  assert.deepEqual([a.available, a.configured, a.message], [true, true, null]);
  assert.deepEqual(a.footer, { version: 2, sha256: 'b'.repeat(64), company: 'Test Co LLC', verifiedAt: '2026-12-21T12:00:00Z' });
  assert.equal(JSON.stringify(a).includes('IGNORED'), false, 'the footer text itself is not kept by the reader');
  const m = CC.normalizeCompliance(msgRaw({})).message;
  assert.deepEqual([m.compliant, m.composeOk, m.wouldChange, m.fullBody], [false, true, true, 'BODY\n\n--\nFOOTER-TEXT']);
  const ok = CC.normalizeCompliance(msgRaw({ compliant_as_written: true, check: 'ok', would_change: false })).message;
  assert.deepEqual([ok.compliant, ok.checkText, ok.wouldChange], [true, '', false]);
  const bad = CC.normalizeCompliance(msgRaw({ compose_ok: false, compose_reason: 'other_footer_present', full_body: null, would_change: null })).message;
  assert.deepEqual([bad.composeOk, bad.fullBody, bad.wouldChange], [false, '', null]); assert.match(bad.composeText, /different footer/);
  assert.match(CC.normalizeCompliance(msgRaw({ compose_ok: false, compose_reason: 'weird_new_code', full_body: null })).message.composeText, /weird_new_code/);
  assert.equal(CC.normalizeCompliance({ configured: false, ok: false, reason: 'footer_not_configured', footer: null, message: null }).configured, false);
});

test('readCompliance makes exactly one call, admin_compliance_check, with the body (or null), and maps every failure to a quiet reason', async () => {
  const calls = []; const mk = (answer) => ({ rpc: async (n, a) => { calls.push([n, a]); const r = typeof answer === 'function' ? answer() : answer; if (r instanceof Error) throw r; return r; } });
  const ok = await CC.readCompliance(mk({ data: msgRaw({}), error: null }), 'hello'); assert.equal(ok.available, true);
  await CC.readCompliance(mk({ data: raw(), error: null }), null);
  assert.deepEqual(calls, [['admin_compliance_check', { p_body: 'hello' }], ['admin_compliance_check', { p_body: null }]]);
  assert.equal((await CC.readCompliance(mk({ data: null, error: { code: 'PGRST202', message: 'Could not find the function secret-detail' } }), 'x')).reason, 'not_installed');
  const denied = await CC.readCompliance(mk({ data: null, error: { code: '42501', message: 'not authorized' } }), 'x'); assert.equal(denied.reason, 'denied'); assert.equal(JSON.stringify(denied).includes('secret'), false);
  assert.equal((await CC.readCompliance(mk(new Error('network down')), 'x')).reason, 'error');
  assert.equal((await CC.readCompliance(mk({ data: { nonsense: 1 }, error: null }), 'x')).reason, 'unreadable');
  assert.equal((await CC.readCompliance({ rpc: () => new Promise(() => {}) }, 'x', 20)).reason, 'timeout');
  await assert.rejects(CC.readCompliance(mk({ data: null, error: { status: 401, message: 'JWT expired' } }), 'x'), /session expired/);
  assert.equal((await CC.readCompliance(null, 'x')).available, false);
});

test('the two gates: footerBlocks stops a save the database cannot compose; approveBlocks stops an approval that is not already compliant; an unavailable check never blocks (the database decides)', () => {
  const n = (o) => CC.normalizeCompliance(o);
  assert.equal(FP.footerBlocks({ available: false }), false); assert.equal(FP.approveBlocks({ available: false }), false);
  assert.equal(FP.footerBlocks(n({ configured: false })), true); assert.equal(FP.approveBlocks(n({ configured: false })), true);
  assert.equal(FP.footerBlocks(n(msgRaw({}))), false, 'a missing footer can be saved: the database adds it');
  assert.equal(FP.approveBlocks(n(msgRaw({}))), true, 'but it cannot be approved until it carries the footer');
  assert.equal(FP.approveBlocks(n(msgRaw({ compliant_as_written: true, check: 'ok', would_change: false }))), false);
  assert.equal(FP.footerBlocks(n(msgRaw({ compose_ok: false, compose_reason: 'footer_text_repeated', full_body: null }))), true);
  assert.equal(FP.approveBlocks(n(msgRaw({ compose_ok: false, compose_reason: 'other_footer_present', compliant_as_written: false }))), true);
});

// ------------------------------------------------------------------------------------------------- 2. the dialogs
const message = { id: 'm1', message_type: 'initial', subject: 'A subject here', body: 'Hello,\n\nA message about your website.\n\n--\nFOOTER-TEXT', status: 'draft' };
const prospect = { id: 'p1', company_name: 'Acme Plumbing', contact_name: 'Sam', contact_email: 'sam@example.com' };
const ctx = () => ({ flash() {}, reload() {}, sessionExpired() {} });
const answerWith = (data) => { const asked = []; CC.compliance.check = async (b) => { asked.push(b); return CC.normalizeCompliance(typeof data === 'function' ? data(b) : data); }; return asked; };

test('the Approve dialog shows the COMPLETE stored message with its footer, and the Approve button is enabled only when the message already carries the footer', async () => {
  resetPage(doc);
  const asked = answerWith(msgRaw({ compliant_as_written: true, check: 'ok', would_change: false, full_body: message.body }));
  QD.openApproveDialog(message, prospect, ctx()); await tick();
  assert.deepEqual(asked, [message.body], 'the check is asked about exactly the stored text');
  const text = openDialog().textContent;
  assert.match(text, /The complete message you are approving/); assert.match(text, /FOOTER-TEXT/); assert.match(text, /already ends with it, once/);
  assert.equal(dialogButton('Approve message').disabled, false);
  assert.doesNotMatch(text, /n8n can pick it up|queued for n8n/, 'the old wording is gone');
  assert.match(text, /only sent later, inside a sending window that you open yourself/);
});

test('a message WITHOUT the footer cannot be approved from the screen (and the database refuses it too)', async () => {
  resetPage(doc);
  answerWith(msgRaw({ compliant_as_written: false, check: 'footer_missing' }));
  QD.openApproveDialog({ ...message, body: 'Hello,\n\nA message about your website.' }, prospect, ctx()); await tick();
  assert.equal(dialogButton('Approve message').disabled, true);
  const dt = openDialog().textContent;
  assert.match(dt, /THIS MESSAGE CANNOT BE APPROVED/); assert.match(dt, /no compliance footer/);
  assert.doesNotMatch(dt, /added for you at the end when you save/, 'the approval dialog never shows a footer the stored message does not have');
  const shown = openDialog().querySelectorAll('pre').map((x) => x.textContent).join('|');
  assert.equal(shown, 'Hello,\n\nA message about your website.', 'the text shown is exactly the stored text');
  resetPage(doc);
  answerWith({ configured: false, ok: false, reason: 'footer_not_configured', footer: null, message: null });
  QD.openApproveDialog(message, prospect, ctx()); await tick();
  assert.equal(dialogButton('Approve message').disabled, true); assert.match(openDialog().textContent, /No compliance footer has been verified/);
});

test('if the footer check is unavailable the dialog says so and does not pretend: Approve stays available because the database still checks', async () => {
  resetPage(doc);
  CC.compliance.check = async () => ({ available: false, reason: 'not_installed' });
  QD.openApproveDialog(message, prospect, ctx()); await tick();
  assert.match(openDialog().textContent, /footer check is not available right now/); assert.match(openDialog().textContent, /database still checks every approval and every send/);
  assert.equal(dialogButton('Approve message').disabled, false);
});

test('Edit draft: a draft that has no footer can be SAVED UNCHANGED (that is how the database adds the footer), and a text the database cannot compose cannot be saved', async () => {
  resetPage(doc);
  answerWith((b) => msgRaw({ compliant_as_written: false, check: 'footer_missing', would_change: true, full_body: b + '\n\n--\nFOOTER-TEXT' }));
  const plain = { ...message, body: 'Hello,\n\nA message about your website and what I noticed on it today.' };
  QD.openEditDialog(plain, prospect, ctx()); await tick();
  assert.equal(dialogButton('Save changes').disabled, false, 'no text change, but saving adds the footer');
  assert.match(openDialog().textContent, /saving adds the compliance footer/); assert.match(openDialog().textContent, /FOOTER-TEXT/);
  resetPage(doc);
  answerWith(msgRaw({ compliant_as_written: true, check: 'ok', would_change: false, full_body: message.body }));
  QD.openEditDialog(message, prospect, ctx()); await tick();
  assert.equal(dialogButton('Save changes').disabled, true, 'nothing to save when nothing changes');
  const body = doc.body.querySelector('#cc-edit-body');
  answerWith(msgRaw({ compose_ok: false, compose_reason: 'other_footer_present', full_body: null, would_change: null }));
  body.value = message.body + '\n\nSomeone Else, 1 Main St, Town, OH 43000. Reply STOP.'; body.dispatch('input'); await wait(520); await tick();
  assert.equal(dialogButton('Save changes').disabled, true); assert.match(openDialog().textContent, /different footer/);
});

test('the preview drops a stale answer: only the newest request may draw', async () => {
  resetPage(doc);
  let n = 0; const gates = [];
  CC.compliance.check = (b) => new Promise((resolve) => { const i = n++; gates.push(() => resolve(CC.normalizeCompliance(msgRaw({ full_body: 'ANSWER-' + i + ' for ' + b })))); });
  const box = doc.body; const seen = [];
  const pv = FP.footerPreview({ getBody: () => 'text', onResult: (r) => seen.push(r.message.fullBody) });
  box.appendChild(pv.el); pv.refresh(true); pv.refresh(true); await tick();
  gates[1](); await tick(); gates[0](); await tick();
  assert.deepEqual(seen, ['ANSWER-1 for text']); assert.match(box.textContent, /ANSWER-1/); assert.doesNotMatch(box.textContent, /ANSWER-0/);
});

test('the deep-report draft dialog shows the complete message, and its save button follows the database answer', async () => {
  resetPage(doc);
  const asked = answerWith((b) => msgRaw({ full_body: b + '\n\n--\nFOOTER-TEXT' }));
  const body = 'Hello,\n\nI noticed your booking page loads slowly on phones and I would be glad to explain two quick fixes.\n\nThank you for your time,\nMike';
  const v = { message: { subject: 'Two quick wins for your site', body, basedOn: [] } };
  const row = { id: 'rep1', revision: 2, report_sha256: 'c'.repeat(64), base_run_sha256: 'd'.repeat(64) };
  DD.openDeepDraftDialog({ id: 'c1', name: 'Acme Plumbing' }, row, v, { reload() {}, flash() {}, sessionExpired() {} }); await tick();
  const text = openDialog().textContent;
  assert.match(text, /The complete message, as it will be sent/); assert.match(text, /FOOTER-TEXT/);
  assert.doesNotMatch(text, /added later by the sending layer/, 'the false notice is gone');
  assert.match(text, /verified compliance footer is added for you when you save/);
  assert.equal(asked[0], body);
});

// ------------------------------------------------------------------------------------------------- 3. wording, config and the public repository
test('no screen says the footer is added "later by the sending layer", and the sender notices say what is true', () => {
  for (const f of walk(JS_DIR).filter((x) => x.endsWith('.js'))) assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /added later by the sending layer|still to be added|not published yet/, path.relative(JS_DIR, f));
  assert.equal(CFG.SENDER_WORKFLOWS.initial.workflow, 'Unified Sender');
});

const BE_DIR = process.env.STARK_BACKEND_DIR ? path.resolve(process.env.STARK_BACKEND_DIR) : path.resolve(JS_DIR, '../../../stark-tech-backend');
const FOOTER_FILE = path.join(BE_DIR, 'research/sql/61-footer-v2.proposed.txt');
function publicFiles() {
  const root = path.resolve(JS_DIR, '../..');
  return walk(root).filter((x) => /\.(js|mjs|html|css|md|json|txt)$/.test(x) && !/node_modules|\.git[\\/]|compliance\.test\.mjs/.test(x)).map((f) => [path.relative(root, f), fs.readFileSync(f, 'utf8')]);
}
test('the public repository holds NO footer wording: the footer lives only in the private database', () => {
  for (const [name, t] of publicFiles()) assert.doesNotMatch(t, /simply reply 'unsubscribe'|regarding our technology services/i, name);
});
// The street address itself is never written in this public repository, not even inside this test: it is read at run time from the private backend
// repository's footer file (when that checkout is present: set STARK_BACKEND_DIR) and searched for in every public file.
test('the public repository holds NO street address (checked against the private footer file when it is available)', { skip: fs.existsSync(FOOTER_FILE) ? false : 'private backend checkout not found (set STARK_BACKEND_DIR)' }, () => {
  const block = fs.readFileSync(FOOTER_FILE, 'utf8').split(/\r?\n\r?\n/)[0].split(/\r?\n/).map((l) => l.trim());
  const addressLines = block.filter((l) => /\d/.test(l) && !/@/.test(l));
  assert.ok(addressLines.length >= 2, 'the footer file has a street line and a city/state/ZIP line');
  for (const [name, t] of publicFiles()) for (const l of addressLines) assert.ok(!t.toLowerCase().includes(l.toLowerCase()), name + ' contains an address line');
});

test('the browser still cannot write a footer or anything else: actions.js is the same three functions; the new module is one read-only call', () => {
  assert.match(read('actions.js'), /const ALLOWED_RPCS = Object\.freeze\(\[\s*'approve_outreach_message',\s*'reject_outreach_message',\s*'edit_outreach_draft'\s*\]\);/);
  const src = read('complianceCheck.js').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  assert.deepEqual([...src.matchAll(/\.rpc\(\s*'([a-z_]+)'/g)].map((m) => m[1]), ['admin_compliance_check']);
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function|localStorage|sessionStorage|fetch\(|XMLHttpRequest|\.from\(\s*['"]|\.insert\(|\.update\(|\.upsert\(|\.delete\(/);
  const comp = read('components/footerPreview.js').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  assert.doesNotMatch(comp, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\.rpc\(|fetch\(/);
  assert.ok(!/footerFrom\(/.test(read('views/communication.js')), 'a follow-up no longer copies a footer from the first email in the browser');
});

test('the new refusal reasons have plain-language text on every screen that can receive them', () => {
  for (const code of ['footer_not_configured', 'other_footer_present', 'footer_text_repeated', 'empty_body']) {
    assert.match(U.reasonText(code), /footer|empty/i, code);
    assert.ok(R.REASON_TEXT ? R.REASON_TEXT[code] : true);
  }
  for (const code of ['footer_missing', 'footer_not_current', 'footer_misplaced', 'footer_altered', 'footer_duplicated']) assert.match(U.reasonText(code), /footer/i, code);
});
