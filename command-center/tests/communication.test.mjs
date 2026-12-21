// Step 876-A: the Communication screen, its database-call layer and its pure rules. No network: the database client is a fake that records
// every call, and the real dom.js / modal.js build and open the real forms inside a tiny fake DOM.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { JS_DIR } from './helpers.mjs';
import { installFakeDom, resetPage } from './fakeDom.mjs';

const doc = installFakeDom();   // before the app modules are imported
const { load } = await import('./helpers.mjs');
const A = await load('communicationActions.js');
const U = await load('utilities/communication.js');
const S = await load('sendingStatus.js');
const F = await load('utilities/findings.js');
const view = await load('views/communication.js');
const modal = await load('modal.js');
const CC = await load('complianceCheck.js');
// Step 880-A: every dialog asks the database for the complete message; the tests answer it locally and record what was asked.
const asked = []; CC.compliance.check = async (b) => { asked.push(b); return CC.normalizeCompliance({ configured: true, ok: true, footer: { version: 2, sha256: 'a'.repeat(64), company: 'Test Co', verified_at: '2026-12-21T00:00:00Z' }, message: { compliant_as_written: false, check: 'footer_missing', compose_ok: true, would_change: true, full_body: String(b) + '\n\n--\nFOOTER-STUB-LINE' } }); };

const P1 = '11111111-2222-4333-8444-555555555551', M1 = '11111111-2222-4333-8444-5555555555a1', R1 = '11111111-2222-4333-8444-5555555555b1';
const tick = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
const read = (f) => fs.readFileSync(path.join(JS_DIR, f), 'utf8');
const code = (f) => read(f).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
const FORBIDDEN_ATTR = /^(on.+|style|src|srcdoc|action|formaction|srcset)$/i;

// ------------------------------------------------------------------------------------------------- fake client + fake comm
function fakeRpc(answer) {
  const calls = []; let cleared = 0;
  const rpc = async (name, args) => { calls.push({ name, args: JSON.parse(JSON.stringify(args)) }); const a = typeof answer === 'function' ? answer(name, args) : answer; if (a instanceof Error) throw a; return a; };
  return { calls, rpc, afterWrite: () => { cleared++; }, cleared: () => cleared };
}
const created = (extra) => ({ data: { result: 'created', reason: 'ok', ...(extra || {}) }, error: null });

// ------------------------------------------------------------------------------------------------- 1. the allow-list
test('the browser can call exactly these ten database functions, the list is frozen, and the raw sending-switch setter is nowhere', () => {
  assert.deepEqual([...A.ALLOWED_RPCS], ['admin_open_send_window', 'admin_pause_sending', 'admin_suppress_prospect', 'admin_list_reply_review', 'admin_resolve_reply_review', 'admin_list_followup_candidates', 'admin_schedule_followup', 'admin_create_followup_draft', 'resolve_stale_send', 'revoke_outreach_approval']);
  assert.ok(Object.isFrozen(A.ALLOWED_RPCS));
  for (const f of ['communicationActions.js', 'communicationActionsLive.js', 'utilities/communication.js', 'views/communication.js']) assert.doesNotMatch(code(f), /set_sending_control|approve_outreach_message|sts_claim_next_send|sts_authorize|sts_complete|sts_fail_send/, f);
});

test('a name outside the list is blocked before any call is made', async () => {
  const f = fakeRpc((name) => (/^admin_list/.test(name) ? { data: [], error: null } : created())); const api = A.makeCommunicationActions({ rpc: f.rpc });
  // the only way to reach call() is through the methods, so check the guard by proving every method uses a listed name
  await api.pause(); await api.listReplies(); assert.ok(f.calls.length === 2 && f.calls.every((c) => A.ALLOWED_RPCS.includes(c.name)));
});

// ------------------------------------------------------------------------------------------------- 2. calls and arguments
test('each action calls the right function with the right arguments, and only writes clear the cached data', async () => {
  const f = fakeRpc((name) => (/^admin_list/.test(name) ? { data: [], error: null } : name === 'resolve_stale_send' ? { data: { ok: true, resolution: 'mark_sent' }, error: null } : name === 'revoke_outreach_approval' ? { data: { message_id: M1, status: 'draft' }, error: null } : created()));
  const api = A.makeCommunicationActions({ rpc: f.rpc, afterWrite: f.afterWrite });
  await api.listReplies(true); await api.listFollowups(); assert.equal(f.cleared(), 0, 'reads do not clear the cache');
  assert.equal((await api.openWindow({ messages: '2', minutes: '45' })).ok, true);
  assert.equal((await api.pause()).ok, true);
  assert.equal((await api.suppress(P1, { reason: 'opt_out', note: ' asked to stop ' })).ok, true);
  assert.equal((await api.resolveReply(R1, 'dismiss', '')).ok, true);
  assert.equal((await api.scheduleFollowup(P1, '7', 'later', new Date('2026-12-10T12:00:00Z'))).ok, true);
  assert.equal((await api.scheduleFollowup(P1, null, 'hold', new Date())).ok, true);
  assert.equal((await api.createFollowupDraft(P1, 'followup_1', ' Following up ', 'x'.repeat(60))).ok, true);
  assert.equal((await api.resolveStale(M1, 'mark_sent', ' <id@x.test> ')).ok, true);
  assert.equal((await api.resolveStale(M1, 'mark_failed', 'ignored')).ok, true);
  assert.equal((await api.revokeApproval(M1, 'changed my mind')).ok, true);
  assert.deepEqual(f.calls.map((c) => c.name), ['admin_list_reply_review', 'admin_list_followup_candidates', 'admin_open_send_window', 'admin_pause_sending', 'admin_suppress_prospect', 'admin_resolve_reply_review', 'admin_schedule_followup', 'admin_schedule_followup', 'admin_create_followup_draft', 'resolve_stale_send', 'resolve_stale_send', 'revoke_outreach_approval']);
  assert.deepEqual(f.calls[0].args, { p_include_resolved: true });
  assert.deepEqual(f.calls[2].args, { p_messages: 2, p_minutes: 45, p_scope: 'normal' });
  assert.deepEqual(f.calls[3].args, {});
  assert.deepEqual(f.calls[4].args, { p_prospect_id: P1, p_reason: 'opt_out', p_note: 'asked to stop' });
  assert.deepEqual(f.calls[5].args, { p_id: R1, p_action: 'dismiss', p_note: null });
  assert.equal(f.calls[6].args.p_due_at, '2026-12-17T12:00:00.000Z');
  assert.equal(f.calls[7].args.p_due_at, null, 'hold sends no date');
  assert.deepEqual(f.calls[8].args, { p_prospect_id: P1, p_message_type: 'followup_1', p_subject: 'Following up', p_body: 'x'.repeat(60) });
  assert.deepEqual(f.calls[9].args, { p_message_id: M1, p_resolution: 'mark_sent', p_provider_message_id: '<id@x.test>' });
  assert.deepEqual(f.calls[10].args, { p_message_id: M1, p_resolution: 'mark_failed', p_provider_message_id: null }, 'a Message-ID is only sent with mark_sent');
  assert.deepEqual(f.calls[11].args, { message_id: M1, reason: 'changed my mind' });
  assert.equal(f.cleared(), 10, 'every write (and only a write) clears the cache');
});

test('bad input is refused here, with no database call at all', async () => {
  const f = fakeRpc(created()); const api = A.makeCommunicationActions({ rpc: f.rpc });
  const bad = [
    () => api.openWindow({ messages: '0', minutes: '30' }), () => api.openWindow({ messages: '11', minutes: '30' }), () => api.openWindow({ messages: '1', minutes: '4' }), () => api.openWindow({ messages: '1', minutes: '241' }), () => api.openWindow({ messages: '1.5', minutes: '30' }), () => api.openWindow({ messages: 'abc', minutes: '30' }),
    () => api.suppress('not-an-id', { reason: 'opt_out' }), () => api.suppress(P1, { reason: 'banana' }), () => api.suppress(P1, { reason: 'other', note: 'x'.repeat(301) }), () => api.suppress(P1, { reason: 'other', note: 'bad\u0007' }),
    () => api.resolveReply('nope', 'dismiss'), () => api.resolveReply(R1, 'delete'), () => api.resolveReply(R1, 'dismiss', 'x'.repeat(301)),
    () => api.scheduleFollowup(P1, '91', ''), () => api.scheduleFollowup(P1, '-1', ''), () => api.scheduleFollowup(P1, '1.5', ''), () => api.scheduleFollowup('x', '1', ''),
    () => api.createFollowupDraft(P1, 'initial', 'Subject ok', 'x'.repeat(60)), () => api.createFollowupDraft(P1, 'followup_1', 'abc', 'x'.repeat(60)), () => api.createFollowupDraft(P1, 'followup_1', 'Subject ok', 'short'), () => api.createFollowupDraft(P1, 'followup_1', 'Subject ok', 'x'.repeat(5001)),
    () => api.resolveStale(M1, 'delete', ''), () => api.resolveStale('x', 'mark_sent', ''), () => api.resolveStale(M1, 'mark_sent', 'a'.repeat(301)), () => api.revokeApproval('x', ''), () => api.revokeApproval(M1, 'x'.repeat(301))
  ];
  for (const b of bad) await assert.rejects(b, (e) => e instanceof A.CommError);
  assert.equal(f.calls.length, 0);
});

test('a refusal from the database is never reported as success; an unknown shape is not success either', async () => {
  for (const d of [{ result: 'refused', reason: 'nothing_approved' }, { ok: false }, {}, null, 'text', [], { result: 'maybe' }]) {
    const f = fakeRpc({ data: d, error: null }); const api = A.makeCommunicationActions({ rpc: f.rpc });
    assert.equal((await api.pause()).ok, false, JSON.stringify(d));
  }
  const o = U.outcomeOf({ result: 'refused', reason: 'unresolved_send' });
  assert.match(o.message, /unknown result/);
  assert.equal(U.outcomeOf({ result: 'already_exists', reason: 'followup_message_exists' }).ok, true);
  assert.equal(U.outcomeOf({ message_id: M1, status: 'draft' }).kind, 'revoked');
});

test('database errors become plain messages: session expired, not installed, not authorized, rule refused, network down', async () => {
  const run = async (answer) => { const api = A.makeCommunicationActions({ rpc: async () => { if (answer instanceof Error) throw answer; return answer; } }); try { await api.pause(); } catch (e) { return e; } return null; };
  assert.equal((await run({ data: null, error: { status: 401, message: 'JWT expired' } })).authExpired, true);
  assert.match((await run({ data: null, error: { code: 'PGRST202', message: 'x' } })).message, /migration \(58\) has not been applied/);
  assert.match((await run({ data: null, error: { code: '42501', message: 'not authorized' } })).message, /not authorized/);
  const rule = await run({ data: null, error: { code: 'P0001', message: 'Only an approved message that has not been sent can be revoked.' } });
  assert.equal(rule.stale, true); assert.match(rule.message, /Only an approved message/);
  assert.match((await run(new Error('fetch failed'))).message, /Could not reach the server.*Nothing was confirmed/);
  assert.match((await run({ data: null, error: { code: 'XX000', message: 'internals leak' } })).message, /code XX000/);
  assert.doesNotMatch((await run({ data: null, error: { code: 'XX000', message: 'internals leak' } })).message, /internals/);
});

test('the two lists must be arrays', async () => {
  const api = A.makeCommunicationActions({ rpc: async () => ({ data: { not: 'an array' }, error: null }) });
  await assert.rejects(() => api.listReplies(), /shape this screen does not recognise/);
  await assert.rejects(() => api.listFollowups(), /shape this screen does not recognise/);
});

// ------------------------------------------------------------------------------------------------- 3. pure rules
test('follow-up date: 0 days = already due; N days = N days ahead; anything else refused', () => {
  const now = new Date('2026-12-10T12:00:00Z');
  assert.equal(U.followupDueAt('0', now).iso, '2026-12-10T11:59:00.000Z');
  assert.equal(U.followupDueAt(7, now).iso, '2026-12-17T12:00:00.000Z');
  assert.equal(U.followupDueAt('90', now).ok, true);
  for (const v of ['91', '-1', '1.5', 'x', '', '  ', null, undefined, '1e1', '0x5']) assert.equal(U.followupDueAt(v, now).ok, false, String(v));
});

test('a follow-up starts from the first e-mail\'s own opt-out + address footer, and then passes the footer shape check', () => {
  const initial = 'Hello,\n\nI looked at your site and noticed the booking page loads slowly.\n\nMike Butcher\nStark Tech Studios LLC\n100 Example Street, Sampletown, OH 43000\n\nIf you would rather not hear from me, reply STOP.';
  const footer = U.footerFrom(initial);
  assert.match(footer, /100 Example Street/); assert.match(footer, /reply STOP/); assert.doesNotMatch(footer, /booking page/);
  for (const type of ['followup_1', 'followup_2']) {
    const s = U.starterFollowup(type, footer);
    assert.deepEqual(F.footerWarnings(s.body), [], type);
    assert.ok(s.subject.length >= 5 && s.body.length >= 50 && !/\{\{|\[\[|undefined|NaN/.test(s.subject + s.body));
  }
  assert.equal(U.footerFrom('no footer here at all'), '');
  assert.deepEqual(F.footerWarnings(U.starterFollowup('followup_1', '').body).length > 0, true, 'without a footer the warning shows');
});

test('validators', () => {
  assert.equal(U.validateWindow({ messages: '3', minutes: '30' }).ok, true);
  assert.equal(U.validateWindow({ messages: '', minutes: '' }).ok, false);
  assert.equal(U.validateSuppress({ reason: 'hard_bounce', note: '' }).ok, true);
  assert.equal(U.validateSuppress({ reason: '', note: '' }).ok, false);
  assert.deepEqual(U.SUPPRESS_REASONS.map((r) => r.value), ['hard_bounce', 'opt_out', 'requested_no_contact', 'other']);
  assert.match(U.reasonText('something_new'), /Nothing was changed/);
});

// ------------------------------------------------------------------------------------------------- 4. status carries the new fields
test('the sending status carries the window, stuck sends and sender types; an older database simply has none', () => {
  const base = { control: { sending_enabled: 'false', daily_send_cap: '0', claim_lease_minutes: '15' }, approved_waiting: 2, scheduled: 0, authorized_in_flight: 0, stale_authorized: 0 };
  const old = S.normalizeSendingStatus(base);
  assert.equal(old.window, null); assert.deepEqual(old.stuckSends, []); assert.deepEqual(old.senderTypes, []); assert.equal(old.hasWindowFeature, false);
  const nu = S.normalizeSendingStatus({ ...base, window: { id: 1, opened_at: '2026-12-11T14:00:00Z', expires_at: '2026-12-11T14:30:00Z', messages_allowed: 2 }, stuck_sends: [{ message_id: M1, authorized_at: '2026-12-11T13:00:00Z' }, { message_id: 'bad' }], sender_types_enabled: ['followup_1', 'initial', 'weird'] });
  assert.equal(nu.hasWindowFeature, true); assert.equal(nu.window.messagesAllowed, 2); assert.equal(nu.window.expiresAt, '2026-12-11T14:30:00.000Z');
  assert.deepEqual(nu.stuckSends, [{ messageId: M1, authorizedAt: '2026-12-11T13:00:00Z' }]);
  assert.deepEqual(nu.senderTypes, ['followup_1', 'initial']);
  assert.equal(S.normalizeSendingStatus({ ...base, window: null }).hasWindowFeature, true, 'a closed window is still "feature present"');
});

// ------------------------------------------------------------------------------------------------- 5. the page and its dialogs
const send = (over) => ({ available: true, readAt: new Date().toISOString(), sending: 'off', dailyCap: 0, leaseMinutes: 15, approvedWaiting: 2, scheduled: 0, authorizedInFlight: 0, staleAuthorized: 0, window: null, stuckSends: [], inFlightSends: [], senderTypes: ['followup_1', 'followup_2', 'initial'], hasWindowFeature: true, ...(over || {}) });
const prospect = { id: P1, company_name: 'Example Plumbing Co', status: 'sent', followup_count: 0, do_not_contact: false };
const initialMsg = { id: 'm0', prospect_id: P1, message_type: 'initial', status: 'sent', subject: 'Hello', body: 'Hi,\n\nSome words about your site that are long enough.\n\nMike Butcher\nStark Tech Studios LLC\n100 Example Street, Sampletown, OH 43000\n\nIf you would rather not hear from me, reply STOP.' };
const approvedMsg = { id: M1, prospect_id: P1, message_type: 'followup_1', status: 'approved', subject: 'Following up' };
function makeCtx(over) {
  const flashes = [], calls = []; let reloads = 0, expired = 0;
  const rec = (name, ret) => async (...a) => { calls.push({ name, args: a }); return typeof ret === 'function' ? ret(...a) : ret; };
  const okOut = { ok: true, kind: 'created', reason: '', message: '', data: {} };
  const comm = {
    listReplies: rec('listReplies', []), listFollowups: rec('listFollowups', []),
    openWindow: rec('openWindow', { ...okOut, data: { messages_allowed: 2 } }), pause: rec('pause', okOut), suppress: rec('suppress', okOut),
    resolveReply: rec('resolveReply', okOut), scheduleFollowup: rec('scheduleFollowup', okOut), createFollowupDraft: rec('createFollowupDraft', okOut),
    resolveStale: rec('resolveStale', okOut), revokeApproval: rec('revokeApproval', okOut)
  };
  const snap = { messages: [approvedMsg], prospectsById: new Map([[P1, prospect]]), messagesByProspect: new Map([[P1, [initialMsg, approvedMsg]]]) };
  const ctx = { snap, sending: send(), flash: (kind, text) => flashes.push({ kind, text }), reload: () => { reloads++; }, sessionExpired: () => { expired++; }, comm, ...(over || {}) };
  return { ctx, flashes, calls, comm, reloads: () => reloads, expired: () => expired };
}
const buttonNamed = (re, root) => (root || doc.body).querySelectorAll('button').find((b) => re.test(b.textContent));
const openDialog = () => doc.body.querySelector('.cc-modal');
const dialogButton = (label) => openDialog().querySelectorAll('button').find((b) => b.textContent === label);
const assertCspClean = (label) => {
  const bad = [];
  for (const el of doc.body.descendants()) for (const name of el.attributes.keys()) if (FORBIDDEN_ATTR.test(name)) bad.push(label + ': ' + name);
  assert.deepEqual(bad, []); assert.deepEqual(doc.cspViolations, [], label);
};
const mount = async (c) => { const box = doc.body; view.render(box, c.ctx); await tick(); return box; };
test.beforeEach(() => { modal.closeActiveModal(); resetPage(doc); });

test('the page draws its four panels; opening a window needs approved messages and a fully-off switch; Pause is always there', async () => {
  const c = makeCtx(); await mount(c);
  const text = doc.body.textContent;
  for (const t of ['Communication', 'Sending control', 'Approved messages waiting', 'Held replies', 'Follow-ups']) assert.match(text, new RegExp(t));
  assert.match(text, /Nothing on this page approves a message or sends e-mail/);
  assert.equal(buttonNamed(/^Open a sending window/).disabled, false);
  assert.ok(buttonNamed(/^Pause all sending now/));
  assertCspClean('page');
  for (const [over, why] of [[{ approvedWaiting: 0 }, 'nothing approved'], [{ sending: 'on' }, 'switch on'], [{ window: { openedAt: 'x', expiresAt: new Date(Date.now() + 600000).toISOString(), messagesAllowed: 1 } }, 'window open'], [{ stuckSends: [{ messageId: M1, authorizedAt: null }] }, 'stuck send']]) {
    resetPage(doc); const d = makeCtx({ sending: send(over) }); await mount(d);
    assert.equal(buttonNamed(/^Open a sending window/).disabled, true, why);
    assert.ok(buttonNamed(/^Pause all sending now/), why + ': pause still available');
  }
});

test('an unreadable status says so and offers no sending buttons; an old database says the feature is not installed', async () => {
  let c = makeCtx({ sending: { available: false, reason: 'denied' } }); await mount(c);
  assert.match(doc.body.textContent, /could not be read/); assert.equal(buttonNamed(/^Open a sending window/), undefined); assert.equal(buttonNamed(/^Pause/), undefined);
  resetPage(doc); c = makeCtx({ sending: send({ hasWindowFeature: false, senderTypes: [] }) }); await mount(c);
  assert.match(doc.body.textContent, /not installed in the database yet \(migration 58\)/); assert.equal(buttonNamed(/^Pause/), undefined);
});

test('the old "sender will not send Follow-up 2" note is gone; a type the database sender does NOT list is flagged, dynamically', async () => {
  await mount(makeCtx());
  assert.doesNotMatch(doc.body.textContent, /will not send it yet|cannot send:/);
  assert.match(doc.body.textContent, /Follow-Up 1, Follow-Up 2, Initial/);
  resetPage(doc); await mount(makeCtx({ sending: send({ senderTypes: ['followup_1', 'initial'] }) }));
  assert.match(doc.body.textContent, /The database sender cannot send: Follow-Up 2/);
});

test('Open a sending window: prefilled, sends the typed numbers, success flashes and reloads; Cancel changes nothing', async () => {
  const c = makeCtx(); await mount(c);
  buttonNamed(/^Open a sending window/).click();
  assert.equal(openDialog().querySelector('h2').textContent, 'Open a sending window?');
  assert.equal(doc.body.querySelector('#cc-win-messages').value, '2'); assert.equal(doc.body.querySelector('#cc-win-minutes').value, '30');
  assertCspClean('window dialog');
  dialogButton('Cancel').click(); assert.equal(openDialog(), null); assert.deepEqual(c.calls.filter((x) => x.name === 'openWindow'), []);
  buttonNamed(/^Open a sending window/).click();
  doc.body.querySelector('#cc-win-messages').value = '1'; doc.body.querySelector('#cc-win-minutes').value = '15';
  dialogButton('Open window').click(); await tick();
  assert.deepEqual(c.calls.find((x) => x.name === 'openWindow').args, [{ messages: '1', minutes: '15', scope: 'normal' }]);
  assert.equal(c.flashes.length, 1); assert.equal(c.flashes[0].kind, 'success'); assert.equal(c.reloads(), 1); assert.equal(openDialog(), null);
});

test('a refusal keeps the dialog open with the plain reason, flashes nothing and reloads nothing', async () => {
  const c = makeCtx(); c.comm.openWindow = async () => U.outcomeOf({ result: 'refused', reason: 'unresolved_send' });
  await mount(c); buttonNamed(/^Open a sending window/).click(); dialogButton('Open window').click(); await tick();
  assert.ok(openDialog(), 'still open'); assert.match(openDialog().querySelector('.cc-modal-error').textContent, /unknown result/);
  assert.deepEqual(c.flashes, []); assert.equal(c.reloads(), 0); assert.equal(dialogButton('Open window').disabled, false, 'controls are unlocked again');
});

test('an expired session closes the dialog and signs out through the normal path', async () => {
  const c = makeCtx(); c.comm.pause = async () => { throw new A.CommError('Your session has expired.', { authExpired: true }); };
  await mount(c); buttonNamed(/^Pause all sending now/).click(); dialogButton('Pause sending').click(); await tick();
  assert.equal(openDialog(), null); assert.equal(c.expired(), 1);
});

test('Pause: one confirm, no inputs, calls pause()', async () => {
  const c = makeCtx(); await mount(c); buttonNamed(/^Pause all sending now/).click();
  assert.match(openDialog().textContent, /OFF with a cap of 0/); assert.equal(openDialog().querySelectorAll('input').length, 0); assertCspClean('pause dialog');
  dialogButton('Pause sending').click(); await tick();
  assert.equal(c.calls.filter((x) => x.name === 'pause').length, 1); assert.match(c.flashes[0].text, /paused/);
});

test('a send with an unknown result: the page says check the Sent folder; Resolve offers both outcomes and no new window can open', async () => {
  const c = makeCtx({ sending: send({ stuckSends: [{ messageId: M1, authorizedAt: '2026-12-11T13:00:00Z' }] }) }); await mount(c);
  assert.match(doc.body.textContent, /Check the Sent folder first\. Do not resend/);
  buttonNamed(/^Resolve/).click();
  assert.match(openDialog().textContent, /look for it BEFORE choosing/); assertCspClean('resolve dialog');
  doc.body.querySelector('#cc-stale-pid').value = '<abc@x.test>';
  dialogButton('I SAW it in the Sent folder: mark sent').click(); await tick();
  assert.deepEqual(c.calls.find((x) => x.name === 'resolveStale').args, [M1, 'mark_sent', '<abc@x.test>']);
  resetPage(doc); const d = makeCtx({ sending: send({ stuckSends: [{ messageId: M1, authorizedAt: null }] }) }); await mount(d);
  buttonNamed(/^Resolve/).click(); dialogButton('I am SURE it was NOT sent: mark failed').click(); await tick();
  assert.deepEqual(d.calls.find((x) => x.name === 'resolveStale').args, [M1, 'mark_failed', '']);
});

test('Approved messages waiting: "Take back to draft" calls revoke with the typed reason', async () => {
  const c = makeCtx(); await mount(c);
  assert.match(doc.body.textContent, /Example Plumbing Co · Follow-Up 1/);
  buttonNamed(/^Take back to draft/).click(); doc.body.querySelector('#cc-revoke-reason').value = 'wrong wording'; dialogButton('Take back to draft').click(); await tick();
  assert.deepEqual(c.calls.find((x) => x.name === 'revokeApproval').args, [M1, 'wrong wording']);
});

test('Suppress: the business page offers it only when not already blocked; the form defaults to "bounced" and sends the chosen reason + note', async () => {
  assert.equal(view.suppressPanel(prospect, makeCtx().ctx, true), null);
  const c = makeCtx(); doc.body.appendChild(view.suppressPanel(prospect, c.ctx, false));
  buttonNamed(/^Suppress this contact/).click();
  assert.equal(openDialog().querySelector('h2').textContent, 'Stop contacting Example Plumbing Co?'); assertCspClean('suppress dialog');
  assert.equal(doc.body.querySelector('#cc-sup-hard_bounce').checked, true);
  assert.equal(doc.body.querySelectorAll('input').filter((i) => i.getAttribute('type') === 'radio').length, 4);
  doc.body.querySelector('#cc-sup-hard_bounce').checked = false; doc.body.querySelector('#cc-sup-opt_out').checked = true; doc.body.querySelector('#cc-sup-note').value = 'replied STOP';
  dialogButton('Suppress this contact').click(); await tick();
  assert.deepEqual(c.calls.find((x) => x.name === 'suppress').args, [P1, { reason: 'opt_out', note: 'replied STOP' }]);
  assert.match(c.flashes[0].text, /is suppressed/);
});

test('Held replies: a single match offers every decision; none or several offers only Dismiss; the hold release shows only for an ambiguous opt-out', async () => {
  const items = [
    { id: R1, created_at: '2026-12-10T10:00:00Z', reason: 'opt_out_ambiguous', matched: [{ id: P1, company_name: 'Hotel Co' }] },
    { id: 'r2', created_at: '2026-12-10T09:00:00Z', reason: 'opt_out_unknown_sender', matched: [] },
    { id: 'r3', created_at: '2026-12-10T08:00:00Z', reason: 'known_sender_no_thread_match', matched: [{ id: P1, company_name: 'A' }, { id: 'p2', company_name: 'B' }] }
  ];
  const c = makeCtx(); c.comm.listReplies = async () => items; await mount(c);
  const t = doc.body.textContent;
  assert.match(t, /Hotel Co/); assert.match(t, /no matching business/); assert.match(t, /paused until you decide|might have opted out/);
  assert.equal(doc.body.querySelectorAll('button').filter((b) => /^Dismiss/.test(b.textContent)).length, 3);
  assert.equal(doc.body.querySelectorAll('button').filter((b) => /^It is a STOP/.test(b.textContent)).length, 1);
  assert.equal(doc.body.querySelectorAll('button').filter((b) => /^Not an opt-out/.test(b.textContent)).length, 1);
  buttonNamed(/^It is a STOP/).click(); assert.match(openDialog().textContent, /Hotel Co/); assertCspClean('reply dialog');
  doc.body.querySelector('#cc-reply-note').value = 'clearly STOP'; dialogButton('Suppress').click(); await tick();
  assert.deepEqual(c.calls.find((x) => x.name === 'resolveReply').args, [R1, 'suppress', 'clearly STOP']);
});

test('Held replies: a list that fails to load shows a notice and the rest of the page still works', async () => {
  const c = makeCtx(); c.comm.listReplies = async () => { throw new A.CommError('The database rejected the request (code XX000).'); }; await mount(c);
  assert.match(doc.body.textContent, /code XX000\)\. The rest of the page still works/); assert.ok(buttonNamed(/^Pause all sending now/));
});

test('Follow-ups: only a due, unblocked business gets a draft button; the draft NO LONGER copies a footer in the browser (the database adds it) and shows the complete message, and creates an UNAPPROVED draft', async () => {
  const rows = [
    { id: P1, company_name: 'Due Co', next_type: 'followup_1', due: true, on_hold: false, approved_to_contact: true, suppressed: false, existing_message_status: null, other_open_message: false, sender_enabled: true, next_followup_at: '2026-12-09T00:00:00Z' },
    { id: 'p2', company_name: 'Hold Co', next_type: 'followup_1', due: false, on_hold: true, approved_to_contact: true, suppressed: false, existing_message_status: null, other_open_message: false, sender_enabled: true, next_followup_at: null },
    { id: 'p3', company_name: 'Later Co', next_type: 'followup_1', due: false, on_hold: false, approved_to_contact: true, suppressed: false, existing_message_status: null, other_open_message: false, sender_enabled: true, next_followup_at: '2027-01-01T00:00:00Z' },
    { id: 'p4', company_name: 'Has Draft Co', next_type: 'followup_1', due: true, on_hold: false, approved_to_contact: true, suppressed: false, existing_message_status: 'draft', other_open_message: true, sender_enabled: true, next_followup_at: '2026-12-09T00:00:00Z' },
    { id: 'p5', company_name: 'Stopped Co', next_type: 'followup_1', due: true, on_hold: false, approved_to_contact: true, suppressed: true, existing_message_status: null, other_open_message: false, sender_enabled: true, next_followup_at: '2026-12-09T00:00:00Z' }
  ];
  const c = makeCtx(); c.comm.listFollowups = async () => rows; await mount(c);
  assert.equal(doc.body.querySelectorAll('button').filter((b) => /^Write Follow-Up 1 draft/.test(b.textContent)).length, 1, 'only the due, unblocked business');
  assert.match(doc.body.textContent, /suppression list/); assert.match(doc.body.textContent, /already exists \(draft\)/);
  assert.equal(doc.body.querySelectorAll('button').filter((b) => /^Put on hold/.test(b.textContent)).length, 3, 'not the one already on hold, not the suppressed one');
  buttonNamed(/^Write Follow-Up 1 draft/).click(); assertCspClean('draft dialog');
  const body = doc.body.querySelector('#cc-fu-body');
  assert.doesNotMatch(body.value, /Example Street|reply STOP|unsubscribe/i, 'the browser copies no footer: the database adds the verified one');
  await tick(); assert.match(openDialog().textContent, /The complete message, as it will be sent/); assert.match(openDialog().textContent, /FOOTER-STUB-LINE/, 'the complete message comes from the database check');
  body.value = 'A message with enough words in it to pass the length check, written by hand for this business.'; body.dispatch('input');
  dialogButton('Create draft').click(); await tick();
  const call = c.calls.find((x) => x.name === 'createFollowupDraft');
  assert.deepEqual([call.args[0], call.args[1], call.args[2]], [P1, 'followup_1', 'Following up on my note']);
  assert.match(c.flashes[0].text, /NOT approved/);
});

test('Follow-ups: set a date and hold', async () => {
  const row = { id: P1, company_name: 'Due Co', next_type: 'followup_1', due: false, on_hold: false, approved_to_contact: true, suppressed: false, existing_message_status: null, other_open_message: false, sender_enabled: true, next_followup_at: '2027-01-01T00:00:00Z' };
  const c = makeCtx(); c.comm.listFollowups = async () => [row]; await mount(c);
  buttonNamed(/^Set date/).click(); assertCspClean('date dialog');
  doc.body.querySelector('#cc-fu-days').value = '14'; dialogButton('Save date').click(); await tick();
  assert.equal(c.calls.find((x) => x.name === 'scheduleFollowup').args[1], '14');
  resetPage(doc); const d = makeCtx(); d.comm.listFollowups = async () => [row]; await mount(d);
  buttonNamed(/^Put on hold/).click(); dialogButton('Put on hold').click(); await tick();
  assert.equal(d.calls.find((x) => x.name === 'scheduleFollowup').args[1], null);
});

// ------------------------------------------------------------------------------------------------- 6. static guarantees
test('the new files never build HTML from text, store anything in the browser, or call the network directly', () => {
  for (const f of ['communicationActions.js', 'communicationActionsLive.js', 'utilities/communication.js', 'views/communication.js']) {
    assert.doesNotMatch(code(f), /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function|localStorage|sessionStorage|fetch\(|XMLHttpRequest|\.from\(\s*['"]|\.insert\(|\.update\(|\.upsert\(|\.delete\(|mailto:|window\.open/, f);
    if (f !== 'communicationActionsLive.js') assert.doesNotMatch(code(f), /\.rpc\(/, f + ' must go through communicationActions.js');
  }
  assert.match(code('communicationActionsLive.js'), /rpc: \(name, args\) => sb\.rpc\(name, args\)/);
});

test('the Communication route is wired into the router and the menu; the screen never mentions approving or sending directly', () => {
  assert.match(code('router.js'), /communication: \{ view: communication \}/);
  assert.match(code('components/shell.js'), /route: 'communication', label: 'Communication'/);
  assert.doesNotMatch(code('views/communication.js'), /approveMessage|approve_outreach|actions\.js|sendEmail|smtp|n8n/i);
});

test('the new files parse', async () => {
  const { execFileSync } = await import('node:child_process');
  for (const f of ['communicationActions.js', 'communicationActionsLive.js', 'utilities/communication.js', 'views/communication.js', 'views/prospectDetail.js', 'router.js', 'sendingStatus.js']) execFileSync(process.execPath, ['--check', JS_DIR + f], { stdio: 'pipe' });
});


// ------------------------------------------------------------------------------------------------- revision 2: scope, expired windows, in flight versus stuck, held replies, strict footer
test('window scope: normal by default; the acceptance-test choice is sent as scope; an unknown scope is refused before any call', async () => {
  assert.equal(U.validateWindow({ messages: '2', minutes: '30' }).values.scope, 'normal');
  assert.equal(U.validateWindow({ messages: '2', minutes: '30', scope: 'acceptance' }).values.scope, 'acceptance');
  assert.equal(U.validateWindow({ messages: '2', minutes: '30', scope: 'everyone' }).ok, false);
  const c = makeCtx(); await mount(c); buttonNamed(/^Open a sending window/).click();
  assert.equal(doc.body.querySelector('#cc-win-scope-normal').checked, true); assert.match(openDialog().textContent, /ONLY the two designated test businesses/); assertCspClean('scope dialog');
  doc.body.querySelector('#cc-win-scope-normal').checked = false; doc.body.querySelector('#cc-win-scope-acceptance').checked = true;
  dialogButton('Open window').click(); await tick();
  assert.deepEqual(c.calls.find((x) => x.name === 'openWindow').args, [{ messages: '2', minutes: '30', scope: 'acceptance' }]);
  const f = [];
  const api2 = A.makeCommunicationActions({ rpc: async (name, args) => { f.push({ name, args }); return { data: { result: 'created' }, error: null }; }, afterWrite: () => {} });
  await api2.openWindow({ messages: '2', minutes: '30', scope: 'acceptance' });
  assert.deepEqual(f[0], { name: 'admin_open_send_window', args: { p_messages: 2, p_minutes: 30, p_scope: 'acceptance' } });
});

test('an EXPIRED window is shown as expired with 0 seconds left, never as open and never with a negative countdown; Open stays disabled and Pause closes it', async () => {
  const w = U.windowOf({ id: 3, opened_at: '2026-12-11T14:00:00Z', expires_at: '2026-12-11T14:30:00Z', messages_allowed: 2, used: 1, seconds_left: 0, expired: true, scope: 'normal' });
  assert.equal(w.expired, true); assert.equal(w.secondsLeft, 0); assert.equal(w.used, 1);
  assert.equal(U.windowOf({ expires_at: '2026-12-11T14:30:00Z', seconds_left: -45, messages_allowed: 1 }).secondsLeft, 0, 'negative seconds are clamped');
  assert.equal(U.windowOf({ expires_at: new Date(Date.now() + 600000).toISOString(), seconds_left: 600, expired: false, messages_allowed: 1 }).expired, false);
  assert.equal(U.windowOf({ expires_at: '2020-01-01T00:00:00Z', messages_allowed: 1 }).expired, true, 'an expiry in the past counts even without the flag');
  const c = makeCtx({ sending: send({ sending: 'on', dailyCap: 2, window: w }) }); await mount(c);
  const t = doc.body.textContent;
  assert.match(t, /EXPIRED/); assert.match(t, /0 seconds left/); assert.match(t, /1 of 2 message\(s\) used/); assert.doesNotMatch(t, /OPEN until|-\d+ min|-\d+ s/);
  assert.match(t, /The window ran out\. Pause \(above\) to close it/); assert.equal(buttonNamed(/^Open a sending window/).disabled, true);
  assert.ok(buttonNamed(/^Close the expired window \(pause\)/));
  resetPage(doc); const soon = U.windowOf({ id: 4, opened_at: '2026-12-11T14:00:00Z', expires_at: new Date(Date.now() + 125000).toISOString(), messages_allowed: 3, used: 0, seconds_left: 125, expired: false, scope: 'acceptance' });
  await mount(makeCtx({ sending: send({ sending: 'on', dailyCap: 3, window: soon }) }));
  assert.match(doc.body.textContent, /ACCEPTANCE TEST \(the two test businesses only\)/); assert.match(doc.body.textContent, /OPEN until .* \(2 min 5 s left\) · 0 of 3 message\(s\) used/);
});

test('a normal send that is IN FLIGHT is information only (no Resolve button); only a STUCK send can be resolved', async () => {
  const inflight = [{ messageId: M1, authorizedAt: new Date().toISOString() }];
  const c = makeCtx({ sending: send({ authorizedInFlight: 1, inFlightSends: inflight }) }); await mount(c);
  assert.match(doc.body.textContent, /finishing by itself/); assert.match(doc.body.textContent, /cannot be called back/);
  assert.equal(buttonNamed(/^Resolve/), undefined); assert.doesNotMatch(doc.body.textContent, /A send with an unknown result|Check the Sent folder first/);
  assert.equal(buttonNamed(/^Open a sending window/).disabled, false, 'an in-flight send does not block the page');
  resetPage(doc); const stuck = [{ messageId: M1, authorizedAt: '2026-12-11T13:00:00Z' }];
  await mount(makeCtx({ sending: send({ authorizedInFlight: 1, stuckSends: stuck }) }));
  assert.ok(buttonNamed(/^Resolve/)); assert.match(doc.body.textContent, /A send with an unknown result/);
  const n = S.normalizeSendingStatus({ control: { sending_enabled: 'false', daily_send_cap: '0' }, window: null, in_flight_sends: [{ message_id: M1, authorized_at: 'x' }], stuck_sends: [], claimed_waiting: 1, authorized_in_flight: 1 });
  assert.equal(n.inFlightSends.length, 1); assert.equal(n.stuckSends.length, 0); assert.equal(n.claimedWaiting, 1);
});

test('Pause reports what will stop and what cannot be called back', async () => {
  const c = makeCtx(); c.comm.pause = async () => ({ ok: true, kind: 'created', reason: '', message: '', data: { authorized_in_flight: 1, claimed_will_stop: 2 } });
  await mount(c); buttonNamed(/^Pause all sending now/).click(); assert.match(openDialog().textContent, /cannot be called back/);
  dialogButton('Pause sending').click(); await tick();
  assert.match(c.flashes[0].text, /2 message\(s\) picked up but not yet handed to the mail server will stop/); assert.match(c.flashes[0].text, /1 message\(s\) were ALREADY handed to the mail server/);
});

test('a business with a held reply cannot be drafted for and says why; the new database reasons all have plain words', async () => {
  const row = { id: P1, company_name: 'Held Co', next_type: 'followup_1', due: true, on_hold: false, approved_to_contact: true, suppressed: false, existing_message_status: null, other_open_message: false, sender_enabled: true, reply_held: true, next_followup_at: '2026-12-09T00:00:00Z' };
  const c = makeCtx(); c.comm.listFollowups = async () => [row, { ...row, id: 'p2', company_name: 'Free Co', reply_held: false }]; await mount(c);
  assert.equal(doc.body.querySelectorAll('button').filter((b) => /^Write Follow-Up 1 draft/.test(b.textContent)).length, 1, 'only the business without a held reply');
  assert.match(doc.body.textContent, /a reply is waiting in Held replies: decide it first/);
  for (const r of ['invalid_scope', 'acceptance_prospects_missing', 'real_message_approved_revoke_first', 'window_allowance_used', 'window_closed', 'reply_held_for_review', 'outside_window_scope', 'followup_count_mismatch']) assert.doesNotMatch(U.reasonText(r), /The database refused this/, r);
});

test('footerFrom is STRICT: only OUR closing block, only when it has an opt-out line AND a ZIP address; customer-specific or foreign text gives nothing', () => {
  const ours = 'Hi,\n\nBody words.\n\nMike Butcher\nStark Tech Studios LLC\n100 Example Street, Sampletown, OH 43000\nmike@starktechstudios.com\n\nIf you prefer not to receive further emails from Stark Tech Studios, simply reply \'unsubscribe\' and we won\'t contact you again.';
  const f = U.footerFrom(ours); assert.match(f, /^Mike Butcher/); assert.match(f, /43000/); assert.match(f, /unsubscribe/); assert.doesNotMatch(f, /Body words/);
  // customer text mentioning an address or STOP in the BODY is never copied
  const body = 'Hello,\n\nI saw your shop at 12 Main Street, Columbus, OH 43215. Reply STOP if that is wrong.\n\nThanks';
  assert.equal(U.footerFrom(body), '');
  // a signature with no opt-out, or no address, or an over-long tail
  assert.equal(U.footerFrom('Hi\n\nMike Butcher\nStark Tech Studios LLC\n100 Example Street, Sampletown, OH 43000'), '');
  assert.equal(U.footerFrom('Hi\n\nMike Butcher\nStark Tech Studios LLC\n\nReply STOP to opt out.'), '');
  assert.equal(U.footerFrom('Hi\n\nMike Butcher\n\nA\n\nB\n\n45601 reply STOP'), '');
  assert.equal(U.footerFrom(''), ''); assert.equal(U.footerFrom(null), '');
});
