// Step 880-B: Sent-folder archive status on the Outgoing Email screens. All data is fake (example.test). No network, no browser.
// The real views are built through the real dom.js, so the checks cover what is actually put on the page.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { JS_DIR } from './helpers.mjs';
import { installFakeDom, resetPage } from './fakeDom.mjs';

const doc = installFakeDom();
const { load } = await import('./helpers.mjs');
const A = await load('mailboxArchive.js');
const O = await load('utilities/outgoing.js');
const listView = await load('views/outgoing.js');
const detailView = await load('views/outgoingDetail.js');
const { onSessionEnd, endSession } = await load('utilities/session.js').then((m) => ({ onSessionEnd: m.onSessionEnd, endSession: m.endSession }));
void onSessionEnd;

const NOW = new Date('2026-12-22T20:00:00Z');
const MSG = (id, over) => Object.assign({ id, prospect_id: 'p-1', message_type: 'initial', subject: 'Subject ' + id, body: 'Body of ' + id, status: 'sent', approved: true, approved_at: '2026-12-22T15:00:00Z', scheduled_at: '2026-12-22T15:30:00Z', sent_at: '2026-12-22T15:31:00Z', created_at: '2026-12-22T14:00:00Z' }, over || {});
const PROSPECT = { id: 'p-1', company_name: 'Example Hardware Co', contact_email: 'owner@example.test', contact_name: 'Pat' };
const snap = (messages) => ({ messages, activities: [], prospectsById: new Map([['p-1', PROSPECT]]), truncated: {} });
const row = (id, state, extra) => Object.assign({ message_id: id, archive_state: state }, extra || {});
const answer = (rows, extra) => Object.assign({ ok: true, enabled: true, enabled_from: '2026-12-22T14:00:00Z', max_attempts: 5, rows, counts: {} }, extra || {});
const norm = (rows, extra) => A.normalizeArchiveStatus(answer(rows, extra), NOW);
const idsOk = { available: true, byId: new Map(), truncated: false };
const text = (el) => el.textContent.replace(/\s+/g, ' ').trim();

// ------------------------------------------------------------------------------------------------ reading
test('normalize: keeps only recognised states and short codes; everything else is dropped, never guessed', () => {
  const n = norm([row('m1', 'archived', { outcome: 'appended', attempts: 1, archived_at: '2026-12-22T16:00:00Z', folder: 'Sent' }), row('m2', 'failed', { reason: 'imap_login_failed', attempts: 2, next_attempt_at: '2026-12-22T17:00:00Z' }),
    row('m3', 'bogus_state'), { archive_state: 'archived' }, null, row('m4', 'needs_review', { reason: 'has spaces <b>x</b>' })]);
  assert.equal(n.available, true); assert.equal(n.enabled, true);
  assert.deepEqual([...n.byId.keys()].sort(), ['m1', 'm2', 'm4']);
  assert.equal(n.byId.get('m1').outcome, 'appended'); assert.equal(n.byId.get('m2').reason, 'imap_login_failed'); assert.equal(n.byId.get('m4').reason, null, 'a reason that is not a short code is dropped');
});
test('normalize: an unreadable answer is "unavailable", not an empty success', () => {
  for (const bad of [null, undefined, 'x', [], {}, { ok: false, rows: [] }, { ok: true }, { ok: true, rows: 'no' }]) assert.equal(A.normalizeArchiveStatus(bad, NOW).available, false);
});
const fakeClient = (result, delay) => ({ rpc: (name, ...rest) => { fakeClient.calls.push([name, ...rest]); return delay ? new Promise((r) => setTimeout(() => r(result), delay)) : Promise.resolve(result); } });
fakeClient.calls = [];
test('read: exactly one call, get_mailbox_archive_status, with no arguments', async () => {
  fakeClient.calls.length = 0;
  const r = await A.readArchiveStatus(fakeClient({ data: answer([row('m1', 'archived')]), error: null }), 500);
  assert.equal(r.available, true); assert.deepEqual(fakeClient.calls, [['get_mailbox_archive_status']]);
});
test('read: not installed / denied / other error / timeout are each reported, and none of them throws', async () => {
  assert.equal((await A.readArchiveStatus(fakeClient({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }), 500)).reason, 'not_installed');
  assert.equal((await A.readArchiveStatus(fakeClient({ data: null, error: { code: '42501', message: 'not authorized' } }), 500)).reason, 'denied');
  assert.equal((await A.readArchiveStatus(fakeClient({ data: null, error: { code: 'XX000', message: 'boom with secret details' } }), 500)).reason, 'error');
  assert.equal((await A.readArchiveStatus(fakeClient({ data: answer([]), error: null }, 200), 20)).reason, 'timeout');
  assert.equal((await A.readArchiveStatus(null, 20)).available, false);
  assert.equal((await A.readArchiveStatus({ rpc: () => { throw new Error('network'); } }, 20)).reason, 'error');
  assert.ok(!JSON.stringify(await A.readArchiveStatus(fakeClient({ data: null, error: { code: 'XX000', message: 'boom with secret details' } }), 500)).includes('secret'));
});
test('read: an expired session is rethrown (so the app signs out), unlike any other failure', async () => {
  await assert.rejects(() => A.readArchiveStatus(fakeClient({ data: null, error: { status: 401, code: 'PGRST301', message: 'JWT expired' } }), 500), (e) => e.authExpired === true);
});
test('session end clears the cache hook without error', () => { A.clearArchiveStatus(); assert.doesNotThrow(() => endSession()); });

// ------------------------------------------------------------------------------------------------ wording
test('every archive state has its own label, a calm explanation, and never claims delivery', () => {
  const states = ['archived', 'pending', 'in_progress', 'failed', 'needs_review', 'paused', 'not_applicable'];
  assert.deepEqual(Object.keys(O.ARCHIVE_STATES).sort(), states.slice().sort());
  const labels = new Set();
  for (const k of states) { const s = O.ARCHIVE_STATES[k]; assert.ok(s.label && s.detail && s.kind); labels.add(s.label); assert.doesNotMatch(s.label + s.detail, /\b(delivered|was delivered|accepted by the recipient|received by)\b/i); }
  assert.equal(labels.size, states.length, 'labels are all different');
  for (const k of ['failed', 'needs_review', 'paused']) assert.match(O.ARCHIVE_STATES[k].detail, /email itself was sent/);
});
test('archiveOf: a message that was not sent has no copy; unread status says "unavailable"; a missing entry says "unknown" (never "archived")', () => {
  const sent = MSG('m1'); const draft = MSG('m2', { status: 'draft', sent_at: null, approved: false });
  assert.equal(O.archiveOf(norm([row('m1', 'archived')]), draft).key, 'none');
  assert.equal(O.archiveOf({ available: false, reason: 'error' }, sent).key, 'unavailable');
  assert.match(O.archiveOf({ available: false, reason: 'not_installed' }, sent).detail, /not installed/);
  assert.equal(O.archiveOf(null, sent).key, 'unavailable');
  assert.equal(O.archiveOf(norm([]), sent).key, 'unknown');
});
test('archiveOf: each state, the reasons for "not archived", the cause of a failure, and an already-present copy', () => {
  const sent = MSG('m1');
  const of = (r) => O.archiveOf(norm([row('m1', r.state, r)]), sent);
  assert.equal(of({ state: 'archived', outcome: 'appended' }).label, 'Copy in Sent folder');
  assert.match(of({ state: 'archived', outcome: 'already_present' }).detail, /already there/);
  assert.match(of({ state: 'not_applicable', reason: 'before_archiving_began' }).detail, /before Sent-folder archiving began/);
  assert.match(of({ state: 'not_applicable', reason: 'no_confirmed_smtp_acceptance' }).detail, /did not record a confirmed SMTP acceptance/);
  assert.equal(of({ state: 'failed', reason: 'imap_login_failed' }).reason, "The mailbox refused the archiver's login.");
  assert.equal(of({ state: 'needs_review', reason: 'append_refused' }).kind, 'danger');
  assert.equal(of({ state: 'failed', reason: 'some_new_code' }).reason, null, 'an unknown code is not shown');
  assert.equal(of({ state: 'archived', reason: 'imap_login_failed' }).reason, null, 'a cause is shown only for failed / needs-review');
  assert.equal(of({ state: 'pending' }).kind, 'info');
});

test('r2: the two new failure codes have plain-English text (a slow mailbox, a duplicate copy) and neither suggests anything was deleted or re-sent', () => {
  for (const [state, reason, expect] of [['failed', 'attempt_deadline', /too slow to answer/], ['needs_review', 'duplicate_copy_detected', /More than one copy/]]) {
    const a = O.archiveOf(norm([row('m1', state, { reason })]), MSG('m1'));
    assert.match(a.reason, expect);
    assert.doesNotMatch(a.detail + ' ' + a.reason, /\b(deleted it|removed|re-?sent|sent again|resend)\b/i);
  }
});

// ------------------------------------------------------------------------------------------------ the real views
test('list view: a Sent-folder column with one badge per message; the send status and the copy status are separate; failure text is calm', () => {
  resetPage(doc);
  const messages = [MSG('m1'), MSG('m2', { sent_at: '2026-12-22T15:41:00Z' }), MSG('m3', { sent_at: '2026-12-22T15:51:00Z' }), MSG('m4', { sent_at: '2026-12-22T15:01:00Z' }), MSG('d1', { status: 'draft', sent_at: null, approved: false, created_at: '2026-12-22T19:00:00Z' })];
  const archive = norm([row('m1', 'archived', { outcome: 'appended' }), row('m2', 'failed', { reason: 'imap_timeout' }), row('m3', 'needs_review', { reason: 'attempts_exhausted' }), row('m4', 'not_applicable', { reason: 'before_archiving_began' })]);
  const container = doc.createElement('div'); listView.render(container, { snap: snap(messages), providerIds: idsOk, archive });
  const t = text(container);
  assert.match(t, /Sent folder/);
  for (const s of ['Copy in Sent folder', 'Copy failed - will retry', 'Copy needs review', 'Not archived']) assert.ok(t.includes(s), s);
  assert.ok(t.includes('The mailbox did not answer in time.') && t.includes('The archive was attempted the maximum number of times.'));
  assert.ok(t.includes('Sent (SMTP submission recorded)'), 'the send status is still shown, separately');
  const rows = container.querySelectorAll('tr').filter((r) => r.className.includes('cc-arow'));
  assert.equal(rows.length, 5);
  const draftRow = rows.find((r) => text(r).includes('Subject d1'));
  assert.ok(draftRow && !/Copy|Not archived/.test(text(draftRow)), 'the unsent draft row has no copy badge');
  assert.ok(draftRow.querySelectorAll('span').some((x) => text(x) === '-'), 'it shows a dash');
  assert.doesNotMatch(t, /\b(was delivered|delivered to|accepted by the recipient)\b/i);
  const headers = container.querySelectorAll('th').map(text); assert.deepEqual(headers, ['Status', 'Sent folder', 'Sent', 'Recipient', 'Subject']);
  assert.ok(container.querySelector('table').className.includes('cc-otable'));
  assert.deepEqual(doc.cspViolations, []);
});
test('list view: when the archive status cannot be read the page still draws, says so once, and shows "unavailable" per row', () => {
  resetPage(doc);
  const container = doc.createElement('div'); listView.render(container, { snap: snap([MSG('m1')]), providerIds: idsOk, archive: { available: false, reason: 'error' } });
  const t = text(container); assert.ok(t.includes('The Sent-folder status could not be read')); assert.ok(t.includes('Copy status unavailable')); assert.ok(t.includes('Subject m1'));
  const none = doc.createElement('div'); listView.render(none, { snap: snap([MSG('m1')]), providerIds: idsOk });   // an older router that does not pass it
  assert.ok(text(none).includes('Copy status unavailable'));
});
test('list view: text from the database reaches the page only as text (a hostile reason code or subject cannot add elements)', () => {
  resetPage(doc);
  const messages = [MSG('m1', { subject: '<img src=x onerror=alert(1)>' })];
  const container = doc.createElement('div'); listView.render(container, { snap: snap(messages), providerIds: idsOk, archive: norm([row('m1', 'failed', { reason: '<script>alert(1)</script>' })]) });
  assert.equal(container.querySelectorAll('img').length + container.querySelectorAll('script').length, 0);
  assert.deepEqual(doc.cspViolations, []);
});
test('detail view: the Delivery evidence panel gains a separate Sent-folder copy line, and the other lines are unchanged', () => {
  resetPage(doc);
  const m = MSG('m1'); const container = doc.createElement('div');
  detailView.render(container, { snap: snap([m]), param: 'm1', providerIds: { available: true, byId: new Map([['m1', '<abc@mail.example.test>']]), truncated: false }, archive: norm([row('m1', 'failed', { reason: 'mailbox_over_quota' })]) });
  const t = text(container);
  for (const s of ['SMTP submission', 'Provider Message-ID', 'Recipient-server acceptance', 'Sent-folder copy', 'Copy failed - will retry', 'The mailbox is full.', 'The email itself was sent.']) assert.ok(t.includes(s), s);
  assert.ok(t.includes('Not recorded in the database') || t.includes('Not recorded'));
  assert.deepEqual(doc.cspViolations, []);
  const un = doc.createElement('div'); detailView.render(un, { snap: snap([MSG('d1', { status: 'draft', sent_at: null, approved: false })]), param: 'd1', providerIds: idsOk, archive: norm([]) });
  assert.ok(text(un).includes('Not sent'));
});

// ------------------------------------------------------------------------------------------------ tripwires
const read = (rel) => fs.readFileSync(path.join(JS_DIR, rel), 'utf8');
const code = (rel) => read(rel).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
test('mailboxArchive.js makes exactly one database call (.rpc("get_mailbox_archive_status") with no arguments) and cannot write or send', () => {
  const src = code('mailboxArchive.js');
  assert.equal((src.match(/\.rpc\(/g) || []).length, 1); assert.match(src, /client\.rpc\('get_mailbox_archive_status'\)/);
  assert.doesNotMatch(src, /\.(insert|update|upsert|delete|from)\(|fetch\(|XMLHttpRequest|innerHTML|localStorage|sessionStorage|sendBeacon/);
  assert.doesNotMatch(src, /import .*\/(actions|auth|modal)\.js/); assert.doesNotMatch(src, /admin_set_archive_enabled|admin_requeue_archive|sts_claim|sts_complete|sts_fail/);
});
test('no other file may call the archive status function or any archive control function', () => {
  const walk = (d) => fs.readdirSync(path.join(JS_DIR, d), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : /\.js$/.test(e.name) ? [path.join(d, e.name)] : []);
  for (const f of walk('.')) {
    const src = code(f);
    assert.doesNotMatch(src, /admin_set_archive_enabled|admin_requeue_archive|sts_claim_next_archive|sts_complete_archive|sts_fail_archive/, f);
    if (f !== 'mailboxArchive.js') assert.ok(!/get_mailbox_archive_status/.test(src), f + ' must not call the archive status function directly');
  }
});
test('the router loads the archive status only for the Outgoing screens, fail-soft, and Refresh clears it', () => {
  const router = code('router.js');
  assert.match(router, /import \{ getArchiveStatus, clearArchiveStatus \} from '\.\/mailboxArchive\.js'/);
  assert.match(router, /if \(r\.name === 'outgoing'\) \{[\s\S]*?ctx\.archive = await getArchiveStatus\(\);[\s\S]*?\n    \}/);
  assert.equal((router.match(/getArchiveStatus\(/g) || []).length, 1);
  assert.match(router, /clearArchiveStatus\(\); \/\/ \.\.\. and the Sent-folder archive status/);
});
test('the new CSS classes exist, and the public repository holds no mailbox address, host name, password or private footer wording', () => {
  const css = fs.readFileSync(new URL('../assets/cc.css', import.meta.url), 'utf8');
  for (const c of ['cc-acell-archive', 'cc-otable']) assert.ok(css.includes('.' + c), c);
  for (const f of ['mailboxArchive.js', 'utilities/outgoing.js', 'views/outgoing.js', 'views/outgoingDetail.js']) {
    const src = read(f);
    assert.doesNotMatch(src, /privateemail|IMAP_PASSWORD|imap\.|mail\.privateemail|@starktechstudios\.com|unsubscribe/i, f);
  }
});
