// Step 801: the Operations view (engine tiles, extra attention entries, Gate 9 sending status).
// Plain Node tests. No network, no DOM, no database: every read is a fake function. All data is invented (example.test addresses).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { JS_DIR, load } from './helpers.mjs';

const O = await load('utilities/operations.js');
const D = await load('utilities/discovery.js');
const S = await load('sendingStatus.js');
const CFG = await load('config.js');
const API = await load('api.js');
const senderCapability = API.senderCapability;
// Step 875: the shipped config now has the weekly pull ON. The tests that describe the OFF behaviour (still a supported setting) pass this explicitly.
const OFF_CONFIG = Object.freeze({ weeklyPull: Object.freeze({ enabled: false, setOn: '2026-12-02', note: 'DISCOVERY_PULL_ENABLED is left unset on purpose.' }) });

const NOW = new Date('2026-12-02T17:00:00Z');
const iso = (hoursAgo) => new Date(NOW.getTime() - hoursAgo * 3600000).toISOString();
const hb = (kind, status, hoursAgo, extra) => Object.assign({ id: kind + hoursAgo + status, kind, status, executor: 'github_actions', error: null, started_at: iso(hoursAgo) }, extra || {});
const disc = (heartbeats, rows) => ({ available: true, heartbeats: heartbeats || [], rows: rows || [], readAt: iso(0) });
const sendOff = (extra) => Object.assign({ available: true, readAt: iso(0), sending: 'off', dailyCap: 0, leaseMinutes: 15, approvedWaiting: 0, scheduled: 0, authorizedInFlight: 0, staleAuthorized: 0 }, extra || {});
const sendOn = (extra) => sendOff(Object.assign({ sending: 'on', dailyCap: 5 }, extra || {}));
const snapOf = (o) => Object.assign({ prospects: [], messages: [], activities: [], truncated: {}, suppressed: new Set(), auditColumns: true }, o || {});
const PROSPECT = (o) => Object.assign({ id: 'p1', company_name: 'Example Hardware Co', status: 'sent', contact_email: 'owner@example.test', do_not_contact: false, replied_at: null, next_followup_at: null }, o || {});
const MSG = (o) => Object.assign({ id: 'm1', prospect_id: 'p1', message_type: 'initial', status: 'draft', approved: false, scheduled_at: null, sent_at: null, created_at: iso(30) }, o || {});
const view = (input) => O.buildOperationsView(Object.assign({ snap: snapOf(), discovery: disc(), sending: sendOff(), now: NOW }, input || {}));
const tileOf = (v, key) => v.ops.tiles.find((t) => t.key === key);
const kinds = (v) => v.ins.needsAttention.map((e) => e.kind);

// ---------------------------------------------------------------------------------------------------- research and pull heartbeats
test('research: live inside 50 hours, stale after, failing after 3 failures in a row, no record when nothing was written', () => {
  assert.equal(tileOf(view({ discovery: disc([hb('research', 'ok', 10)]) }), 'research').state, 'live');
  const stale = tileOf(view({ discovery: disc([hb('research', 'ok', 60)]) }), 'research');
  assert.equal(stale.state, 'stale');
  assert.match(stale.headline, /2 days|60 hours/);
  assert.match(stale.note, /switched this job off on purpose/);
  assert.equal(tileOf(view({ discovery: disc([hb('research', 'ok', 80), hb('research', 'failed', 56), hb('research', 'failed', 32), hb('research', 'failed', 8)]) }), 'research').state, 'failing');
  assert.equal(tileOf(view({ discovery: disc([]) }), 'research').state, 'no_record');
  assert.equal(tileOf(view({ discovery: disc([hb('research', 'failed', 5)]) }), 'research').state, 'stale', 'only a failure, never a success: not live');
});

test('research: a latest failure inside the limit is still live, but says so', () => {
  const t = tileOf(view({ discovery: disc([hb('research', 'ok', 30), hb('research', 'failed', 6, { error: 'robots.txt blocked' })]) }), 'research');
  assert.equal(t.state, 'live');
  assert.match(t.alerts.join(' '), /most recent run failed.*robots\.txt blocked/);
});

test('every research and pull timestamp is an ISO string with the executor, so the screen can show when and by whom', () => {
  const t = tileOf(view({ discovery: disc([hb('research', 'ok', 10, { executor: 'github_actions' })]) }), 'research');
  const e = t.evidence.find((x) => x.label === 'Last successful run');
  assert.equal(e.at, iso(10));
  assert.equal(e.text, 'GitHub Actions');
});

// ---------------------------------------------------------------------------------------------------- weekly pull: configured is not verified
test('weekly pull configured OFF is shown as disabled by CONFIGURATION, never as verified or live', () => {
  const t = tileOf(view({ configured: OFF_CONFIG, discovery: disc([hb('research', 'ok', 10)]) }), 'pull');
  assert.equal(t.state, 'disabled');
  assert.equal(t.basis, 'configured');
  assert.match(t.basisLabel, /not verified/);
  assert.match(t.note, /cannot be read from this page/);
  assert.match(t.evidence.map((e) => e.text).join(' '), /config\.js says off/);
  assert.ok(!/verified from a database/i.test(t.basisLabel));
});

test('the real config ships with the weekly pull configured ON (Step 875 activation), and it is a frozen, dated setting', () => {
  assert.equal(CFG.CONFIGURED_SETTINGS.weeklyPull.enabled, true);
  assert.match(CFG.CONFIGURED_SETTINGS.weeklyPull.setOn, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(Object.isFrozen(CFG.CONFIGURED_SETTINGS));
  assert.equal(O.isPullConfiguredOff(), false);
  assert.equal(O.isPullConfiguredOff(OFF_CONFIG), true, 'the OFF setting is still understood');
});

test('a pull recorded AFTER config.js was last checked raises a configuration warning; an older one does not', () => {
  const checkedEarlier = { weeklyPull: { enabled: false, setOn: '2026-11-20', note: '' } };
  const after = view({ configured: checkedEarlier, discovery: disc([hb('research', 'ok', 10), hb('pull', 'ok', 2)]) });
  assert.match(tileOf(after, 'pull').alerts.join(' '), /config\.js says the pull is off/);
  assert.ok(kinds(after).includes('config'));
  const old = view({ configured: checkedEarlier, discovery: disc([hb('research', 'ok', 10), hb('pull', 'ok', 24 * 20)]) });
  assert.deepEqual(tileOf(old, 'pull').alerts, []);
  assert.ok(!kinds(old).includes('config'));
  // the real setting was checked today, so a run earlier the same day is not a conflict
  assert.ok(!kinds(view({ discovery: disc([hb('research', 'ok', 10), hb('pull', 'ok', 2)]) })).includes('config'));
});

test('with the pull configured off, a missing pull is NOT an attention item (the watchdog problem), but research still is', () => {
  const v = view({ configured: OFF_CONFIG, discovery: disc([hb('research', 'ok', 10)]) });
  assert.ok(!kinds(v).includes('research'));
  const bad = view({ configured: OFF_CONFIG, discovery: disc([hb('research', 'ok', 70)]) });
  assert.ok(kinds(bad).includes('research'), 'stale research is still flagged');
  const h = D.healthOf([hb('research', 'ok', 10)], [], NOW, { skipPull: true });
  assert.equal(h.status, 'green');
  assert.notEqual(D.healthOf([hb('research', 'ok', 10), hb('pull', 'ok', 24 * 14)], [], NOW).status, 'green', 'without skipPull the old rule is unchanged');
});

test('if the pull is NOT configured off, it is judged from its heartbeats like research (9 days)', () => {
  const on = { weeklyPull: { enabled: true, setOn: '2026-12-02' } };
  const t = (hbs) => O.buildOperations({ snap: snapOf(), insights: view().ins, discovery: disc(hbs), sending: sendOff(), now: NOW, configured: on }).tiles.find((x) => x.key === 'pull');
  assert.equal(t([hb('pull', 'ok', 24 * 3)]).state, 'live');
  assert.equal(t([hb('pull', 'ok', 24 * 13)]).state, 'stale');
  assert.equal(t([]).state, 'no_record');
  assert.equal(t([hb('pull', 'ok', 24 * 3)]).basis, 'database');
});

// ---------------------------------------------------------------------------------------------------- Gate 9 sending status
test('sending OFF is read from the database and shown as disabled and verified', () => {
  const t = tileOf(view({ sending: sendOff() }), 'sending');
  assert.equal(t.state, 'disabled');
  assert.equal(t.basis, 'database');
  assert.equal(t.evidence.find((e) => e.label === 'Switch read').at, iso(0));
});

test('sending ON says "switched on", not "live", and says n8n is not monitored', () => {
  const t = tileOf(view({ sending: sendOn() }), 'sending');
  assert.equal(t.state, 'enabled');
  assert.equal(t.stateLabel, 'Switched on');
  assert.match(t.note, /n8n sender is running is not monitored/);
  assert.match(tileOf(view({ sending: sendOn({ dailyCap: 0 }) }), 'sending').alerts.join(' '), /daily cap is 0/);
});

test('an unreadable or unrecognised sending status is "unavailable" and nothing is assumed', () => {
  for (const reason of ['denied', 'not_installed', 'timeout', 'error', 'unreadable']) {
    const t = tileOf(view({ sending: { available: false, reason, readAt: iso(0) } }), 'sending');
    assert.equal(t.state, 'unavailable', reason);
    assert.equal(t.basis, 'none');
    assert.ok(/Sending status could not be read/.test(t.headline));
  }
  const unknown = tileOf(view({ sending: sendOff({ sending: 'unknown' }) }), 'sending');
  assert.equal(unknown.state, 'unavailable');
  assert.ok(!/switched on|switched off/i.test(unknown.headline));
  assert.equal(view({ sending: undefined }).ops.tiles.length, 5, 'a missing sending result never throws');
});

test('the hand-set "published" flags in config.js are never used to describe sending on the tile', () => {
  const src = fs.readFileSync(path.join(JS_DIR, 'utilities/operations.js'), 'utf8');
  assert.ok(!/SENDER_WORKFLOWS|senderState|\.published/.test(src.replace(/^\s*\/\/.*$/gm, '')), 'operations.js must not read the manual published flags');
});

test('waiting-to-send explanation comes from the database switch when it was read, and falls back to the config wording when it was not', () => {
  const snap = snapOf({ prospects: [PROSPECT({ status: 'researched' })], messages: [MSG({ status: 'approved', approved: true })] });
  const note = (sending) => view({ snap, sending }).ins.needsAttention.find((e) => e.kind === 'waiting').note;
  assert.match(note(sendOff()), /sending is switched off in the database/);
  assert.match(note(sendOn()), /switched on in the database\. Whether the n8n sender is running/);
  // Step 880-A: config.js now marks the Unified Sender as published, so the fallback wording only appears for a sender that is NOT marked published. Mark one that way for this check only.
  const was = CFG.SENDER_WORKFLOWS.initial.published; CFG.SENDER_WORKFLOWS.initial.published = false;
  try { assert.match(note({ available: false, reason: 'denied' }), /according to Command Center configuration/); } finally { CFG.SENDER_WORKFLOWS.initial.published = was; }
});

test('Step 880-A: the sender notices are corrected: one Unified Sender, supports Initial / Follow-Up 1 / Follow-Up 2, supported is kept apart from live publication, and nothing says the footer is still to be added', () => {
  const W = CFG.SENDER_WORKFLOWS;
  for (const t of ['initial', 'followup_1', 'followup_2']) {
    assert.equal(W[t].workflow, 'Unified Sender', t); assert.equal(W[t].supported, true, t + ' is supported by the Unified Sender');
    assert.equal(W[t].published, true, t + ' is marked published by the owner (the app cannot verify it)');
  }
  assert.match(W.followup_2.tested, /successfully tested on 2026-12-14/);
  assert.equal(W.initial.tested, undefined);
  const text = JSON.stringify(W) + JSON.stringify(CFG.AUTOMATION_SYSTEMS);
  assert.doesNotMatch(text, /still to be added|not published yet|passed QA|Initial Approved Sender|Follow-Up Sender|never sent by it|refuses this type/);
  // capability (supported) is reported apart from the owner flag, and nothing is ever reported as independently verified
  const cap2 = senderCapability('followup_2');
  assert.equal(cap2.supported, true); assert.equal(cap2.state, 'ready'); assert.equal(cap2.liveVerified, false); assert.match(cap2.tested, /2026-12-14/);
  const none = senderCapability('followup_3'); assert.equal(none.supported, false); assert.equal(none.state, 'none');
  // the System Status coverage lists all three types, each "supported" and each "not independently verified"
  const fu = view({ snap: snapOf(), sending: sendOn() }).ins.systemHealth.systems.find((x) => x.key === 'followup_sender');
  assert.deepEqual(fu.coverage.map((c) => [c.messageType, c.supported, c.liveVerified]), [['followup_1', true, false], ['followup_2', true, false]]);
  assert.match(fu.coverage[1].tested, /successfully tested on 2026-12-14/);
});

test('submitted means handed to the mail server; the screens never claim delivery', () => {
  const snap = snapOf({ prospects: [PROSPECT()], messages: [MSG({ id: 'm2', status: 'sent', approved: true, sent_at: iso(5) })] });
  const v = view({ snap, sending: sendOn() });
  const s = tileOf(v, 'sending').evidence.find((e) => e.label === 'Last email submitted to SMTP');
  assert.equal(s.at, iso(5));
  assert.match(s.text, /delivery to the recipient is not recorded/);
  const all = JSON.stringify(v.ops);
  assert.ok(!/\bdelivered\b|\bconfirmed delivery\b|\bdelivery confirmed\b/i.test(all));
  assert.equal(tileOf(view({ snap: snapOf() }), 'sending').evidence.find((e) => e.label === 'Last email submitted to SMTP').text, 'None recorded');
});

// ---------------------------------------------------------------------------------------------------- unmonitored systems (n8n)
test('replies and follow-ups are "Not monitored" even when there is plenty of recent history', () => {
  const snap = snapOf({
    prospects: [PROSPECT({ status: 'replied', replied_at: iso(1) })],
    messages: [MSG({ id: 'm3', message_type: 'followup_1', status: 'sent', approved: true, sent_at: iso(2) })],
    activities: [{ id: 'a1', prospect_id: 'p1', activity_type: 'reply_received', created_at: iso(1) }]
  });
  const v = view({ snap, sending: sendOn(), discovery: disc([hb('research', 'ok', 1)]) });
  for (const key of ['replies', 'followups']) {
    const t = tileOf(v, key);
    assert.equal(t.state, 'not_monitored', key);
    assert.equal(t.basis, 'evidence');
    assert.match(t.headline, /not monitored/);
  }
  assert.equal(tileOf(v, 'replies').evidence.find((e) => e.label === 'Last reply recorded').at, iso(1));
  assert.match(tileOf(v, 'replies').note, /parks for manual review are not read/);
  assert.ok(!v.ops.tiles.some((t) => t.key !== 'research' && t.key !== 'pull' && t.state === 'live'), 'only a heartbeat can make a tile Live');
});

// ---------------------------------------------------------------------------------------------------- attention list
const CAND = (o) => Object.assign({ id: 'c1', name: 'Acme Plumbing', qualification: 'qualified', research_status: 'done', research_summary: { identity: { verdict: 'match' } }, research_error: null, prospect_id: null, crm_status: 'clear', researched_at: iso(48) }, o || {});

test('researched businesses awaiting verification become ONE attention entry (in-CRM, mismatched-website and unresearched are excluded)', () => {
  const rows = [CAND({ id: 'c1' }), CAND({ id: 'c2', name: 'Beta Roofing', researched_at: iso(24) }), CAND({ id: 'c3', prospect_id: 'p9' }),
    CAND({ id: 'c4', research_summary: { identity: { verdict: 'mismatch' } } }), CAND({ id: 'c5', research_status: 'claimed', research_claimed_at: iso(0.1) })];
  const v = view({ discovery: disc([hb('research', 'ok', 5)], rows) });
  const e = v.ins.needsAttention.find((x) => x.kind === 'verify');
  assert.equal(e.count, 2);
  assert.equal(e.severity, 'waiting');
  assert.equal(e.items[0].label, 'Acme Plumbing', 'oldest first');
  assert.match(e.items[0].href, /^#\/discovery\/c1$/);
  assert.match(e.href, /stage=awaiting_verification/);
  assert.match(e.rule, /Nothing is approved, drafted or contacted/);
  assert.equal(v.ins.nextActions.find((a) => a.kind === 'verify').label, 'Verify 2 researched businesses');
});

test('failing research is a failure entry; stale research is a "needs a look" entry; healthy research adds nothing', () => {
  const failing = view({ discovery: disc([hb('research', 'ok', 90), hb('research', 'failed', 60), hb('research', 'failed', 36), hb('research', 'failed', 12)]) });
  assert.equal(failing.ins.needsAttention.find((e) => e.kind === 'research').severity, 'failure');
  const stale = view({ discovery: disc([hb('research', 'ok', 70)]) });
  assert.equal(stale.ins.needsAttention.find((e) => e.kind === 'research').severity, 'warning');
  assert.ok(!kinds(view({ discovery: disc([hb('research', 'ok', 5)]) })).includes('research'));
});

test('duplicates: a stale authorized send is NOT added when the same situation is already listed as possibly stuck', () => {
  const stuckMsg = MSG({ id: 'm9', status: 'scheduled', approved: true, scheduled_at: iso(2) });
  const withStuck = view({ snap: snapOf({ prospects: [PROSPECT()], messages: [stuckMsg] }), sending: sendOn({ staleAuthorized: 1 }) });
  assert.ok(kinds(withStuck).includes('stuck'));
  assert.ok(!kinds(withStuck).includes('stale_send'));
  assert.match(tileOf(withStuck, 'sending').alerts.join(' '), /authorized over 30 minutes ago/, 'still visible on the tile');
  const alone = view({ sending: sendOn({ staleAuthorized: 2 }) });
  assert.ok(kinds(alone).includes('stale_send'));
  assert.equal(alone.ins.needsAttention.find((e) => e.kind === 'stale_send').count, 2);
  assert.ok(!kinds(view({ sending: sendOn({ staleAuthorized: 0 }) })).includes('stale_send'));
});

test('no entry kind appears twice, every entry has a real link, and routine information never inflates the attention count', () => {
  const snap = snapOf({
    prospects: [PROSPECT({ status: 'replied', replied_at: iso(3) }), PROSPECT({ id: 'p2', company_name: 'Other Co', status: 'needs_review', created_at: iso(10) })],
    messages: [MSG({ status: 'draft' }), MSG({ id: 'm5', status: 'approved', approved: true })]
  });
  const v = view({ snap, sending: sendOff(), discovery: disc([hb('research', 'ok', 5)], [CAND()]) });
  const ks = kinds(v);
  assert.equal(new Set(ks).size, ks.length);
  v.ins.needsAttention.forEach((e) => { assert.match(e.href, /^#\//); e.items.forEach((i) => assert.match(i.href, /^#\//)); });
  assert.equal(v.ins.needsAttention.find((e) => e.kind === 'waiting').severity, 'info', 'approved-and-waiting stays informational');
  const order = CFG.ATTENTION.nextActionOrder;
  const ranked = ks.slice().sort((a, b) => order.indexOf(a) - order.indexOf(b));
  assert.deepEqual(ks, ranked, 'the list follows the configured priority order');
  assert.equal(ks[0], 'replies');
  assert.ok(ks.indexOf('verify') < ks.indexOf('review') && ks.indexOf('drafts') < ks.indexOf('verify'));
});

test('"sending is off" is routine, so it is shown on the tile only and is never an attention item by itself', () => {
  const v = view({ sending: sendOff(), discovery: disc([hb('research', 'ok', 5)]) });
  assert.deepEqual(kinds(v), []);
});

// ---------------------------------------------------------------------------------------------------- missing data and failed reads
test('discovery unavailable (missing tables, timeout, denied): tiles say unavailable, no attention entries are invented, nothing throws', () => {
  for (const d of [{ available: false, heartbeats: [], rows: [], missing: true }, { available: false, heartbeats: [], rows: [], timedOut: true }, { available: false }, null, undefined]) {
    const v = view({ configured: OFF_CONFIG, discovery: d, sending: sendOn() });
    assert.equal(tileOf(v, 'research').state, 'unavailable');
    assert.equal(tileOf(v, 'pull').state, 'disabled', 'a configured value does not depend on the read; it just cannot be cross-checked');
    assert.match(tileOf(v, 'pull').evidence.map((e) => e.text).join(' '), /could not be detected/);
    assert.ok(!kinds(v).some((k) => ['verify', 'research', 'config'].includes(k)));
    assert.equal(v.ops.sources.find((s) => s.key === 'discovery').ok, false);
  }
  assert.match(view({ discovery: { available: false, missing: true } }).ops.sources.find((s) => s.key === 'discovery').detail, /not installed/);
});

test('everything missing at once still produces five tiles, three source notes and a normal insights object', () => {
  const v = O.buildOperationsView({ snap: snapOf(), now: NOW });
  assert.equal(v.ops.tiles.length, 5);
  assert.deepEqual(v.ops.tiles.map((t) => t.key), O.TILE_ORDER);
  assert.equal(v.ops.sources.length, 3);
  assert.ok(Array.isArray(v.ins.needsAttention));
});

test('output is JSON-safe and carries no email address, phone number, subject or body', () => {
  const snap = snapOf({ prospects: [PROSPECT({ status: 'replied', replied_at: iso(1), contact_email: 'owner@example.test', contact_phone: '555-0100' })],
    messages: [MSG({ subject: 'SECRET SUBJECT', body: 'SECRET BODY', status: 'sent', sent_at: iso(4), approved: true })] });
  const v = view({ snap, sending: sendOn({ staleAuthorized: 1 }), discovery: disc([hb('research', 'ok', 5)], [CAND()]) });
  const text = JSON.stringify(v.ops) + JSON.stringify(v.ins.needsAttention) + JSON.stringify(v.ins.nextActions);
  assert.deepEqual(JSON.parse(JSON.stringify(v.ops)), v.ops);
  assert.ok(!/@|555-0100|SECRET/.test(text), 'no address, phone, subject or body');
});

// ---------------------------------------------------------------------------------------------------- the sending-status reader (fake client)
const fakeClient = (answer) => { const calls = []; return { calls, rpc: async (...args) => { calls.push(args); return typeof answer === 'function' ? answer() : answer; } }; };
const GOOD = { control: { sending_enabled: 'false', daily_send_cap: '0', claim_lease_minutes: '15' }, approved_waiting: 2, scheduled: 0, authorized_in_flight: 0, stale_authorized: 0 };

test('the reader calls get_sending_status with NO arguments and returns a small checked object', async () => {
  const c = fakeClient({ data: GOOD, error: null });
  const r = await S.readSendingStatus(c, 1000);
  assert.deepEqual(c.calls, [['get_sending_status']]);
  assert.equal(r.available, true);
  assert.equal(r.sending, 'off');
  assert.equal(r.dailyCap, 0);
  assert.equal(r.approvedWaiting, 2);
  assert.equal(r.staleAuthorized, 0);
});

test('the sending switch is "on" or "off" only for the exact strings true / false; anything else is unknown', () => {
  const sw = (v) => S.normalizeSendingStatus({ control: { sending_enabled: v } }).sending;
  assert.equal(sw('true'), 'on');
  assert.equal(sw('false'), 'off');
  for (const v of [true, false, 'TRUE', '1', '', null, undefined, 'yes']) assert.equal(sw(v), 'unknown', String(v));
  assert.equal(S.normalizeSendingStatus({ control: { sending_enabled: 'false', daily_send_cap: 'abc' }, approved_waiting: -3, stale_authorized: 'x' }).dailyCap, null);
  assert.equal(S.normalizeSendingStatus({ control: { sending_enabled: 'false' }, approved_waiting: -3 }).approvedWaiting, null);
  for (const bad of [null, undefined, 'text', [], {}, { control: null }, { control: 'x' }]) assert.equal(S.normalizeSendingStatus(bad).available, false);
});

test('failed reads never throw and never leak the raw error text', async () => {
  const cases = [
    [{ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.get_sending_status secret-detail' } }, 'not_installed'],
    [{ data: null, error: { code: '42501', message: 'Not authorized.' } }, 'denied'],
    [{ data: null, error: { code: 'XX000', message: 'boom with internals' } }, 'error'],
    [{ data: { weird: true }, error: null }, 'unreadable']
  ];
  for (const [answer, reason] of cases) {
    const r = await S.readSendingStatus(fakeClient(answer), 1000);
    assert.equal(r.available, false);
    assert.equal(r.reason, reason);
    assert.ok(!/secret-detail|internals/.test(JSON.stringify(r)));
  }
  const thrown = await S.readSendingStatus(fakeClient(() => { throw new Error('network down'); }), 1000);
  assert.equal(thrown.reason, 'error');
  assert.equal((await S.readSendingStatus(null, 1000)).available, false);
});

test('a read that hangs is reported as a timeout instead of blocking the page', async () => {
  const hang = { rpc: () => new Promise(() => {}) };
  const t0 = Date.now();
  const r = await S.readSendingStatus(hang, 30);
  assert.equal(r.reason, 'timeout');
  assert.ok(Date.now() - t0 < 1000);
});

test('an expired session is rethrown (so the app signs out), unlike any other failure', async () => {
  await assert.rejects(() => S.readSendingStatus(fakeClient({ data: null, error: { status: 401, code: 'PGRST301', message: 'JWT expired' } }), 1000), (e) => e.authExpired === true);
});

// ---------------------------------------------------------------------------------------------------- tripwires: nothing here can change anything
const read = (rel) => fs.readFileSync(path.join(JS_DIR, rel), 'utf8');
const codeOnly = (rel) => read(rel).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
const allJs = (dir) => fs.readdirSync(path.join(JS_DIR, dir), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? allJs(path.join(dir, e.name)) : /\.js$/.test(e.name) ? [path.join(dir, e.name)] : []);

test('sendingStatus.js makes exactly one database call: .rpc("get_sending_status") with no arguments, and nothing else', () => {
  const src = codeOnly('sendingStatus.js');
  assert.equal((src.match(/\.rpc\(/g) || []).length, 1);
  assert.match(src, /client\.rpc\('get_sending_status'\)/);
  assert.doesNotMatch(src, /\.(insert|update|upsert|delete|from)\(|fetch\(|XMLHttpRequest|innerHTML|localStorage|sessionStorage/);
  assert.doesNotMatch(src, /import .*\/(actions|auth|modal)\.js/);
});

test('the write allow-list is untouched: actions.js still has exactly the three approval functions, and no other file may call a Gate 9 control function', () => {
  const actions = read('actions.js');
  assert.match(actions, /const ALLOWED_RPCS = Object\.freeze\(\[\s*'approve_outreach_message',\s*'reject_outreach_message',\s*'edit_outreach_draft'\s*\]\);/);
  assert.equal((actions.match(/\bcallRpc\(\s*'/g) || []).length, 3);
  assert.doesNotMatch(actions, /get_sending_status/);
  for (const f of allJs('.')) {
    const src = codeOnly(f);
    // Step 876-A (director decision): the browser may now revoke an approval and resolve a stuck send, but ONLY through communicationActions.js (its own frozen allow-list, tested in communication.test.mjs).
    // The raw switch/cap setter (set_sending_control) stays unreachable from the browser everywhere.
    assert.doesNotMatch(src, /set_sending_control/, f + ' must not call the raw sending-switch setter');
    if (f !== 'communicationActions.js') assert.doesNotMatch(src, /revoke_outreach_approval|resolve_stale_send/, f + ' must not call a Gate 9 control function');
    if (f !== 'sendingStatus.js' && f !== path.join('ai', 'starkAiAccess.js')) assert.ok(!/get_sending_status/.test(src), f + ' must not call the status function directly');
  }
});

test('api.js has no rpc call and no write; the new discovery read is select-only', () => {
  const api = read('api.js');
  assert.deepEqual([...api.matchAll(/\.(insert|update|upsert|delete)\(/g)], []);
  assert.deepEqual([...api.matchAll(/\.rpc\(/g)], []);
  const fn = /async function selectOperationsDiscovery[\s\S]*?\n}\n/.exec(api)[0];
  assert.match(fn, /\.select\(/);
  assert.doesNotMatch(fn, /contact_email|contact_phone|'email'|'phone'/);
  const cols = (/const OPS_CANDIDATE_COLUMNS = \[([\s\S]*?)\]\.join/.exec(api) || [])[1] || '';
  assert.ok(!/email|phone/.test(cols), 'no email or phone value is requested');
});

test('the Operations screens have no buttons, forms or event handlers (no control surface in PR A) and no HTML sinks', () => {
  for (const f of ['components/operations.js', 'utilities/operations.js', 'views/overview.js', 'views/status.js']) {
    const src = codeOnly(f);
    assert.doesNotMatch(src, /h\('(button|form|input|select|textarea)'|\bon:\s*\{|addEventListener|innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function|localStorage|sessionStorage|fetch\(|window\.open|mailto:/, f);
    assert.doesNotMatch(src, /href: *['"`]https?:/, f + ': links stay in-app');
  }
});

test('the router loads the two Operations reads for Overview and System Status only, and keeps its single .rpc call', () => {
  const router = codeOnly('router.js');
  assert.match(router, /if \(r\.name === 'overview' \|\| r\.name === 'status'\) \{\s*const both = await Promise\.all\(\[getOperationsDiscovery\(\), getSendingStatus\(\)\]\);/);
  assert.equal((router.match(/\.rpc\(/g) || []).length, 1);
  assert.match(router, /clearSendingStatus\(\); \/\/ Refresh re-reads the sending status too/);
});

test('every state and the new severity have CSS, and the screens use the new wording', () => {
  const css = fs.readFileSync(path.join(JS_DIR, '../assets/cc.css'), 'utf8');
  for (const k of Object.keys(O.STATES)) assert.ok(css.includes('.cc-eng-' + k), 'no CSS for state ' + k);
  for (const k of ['cc-eng-grid', 'cc-eng-alert', 'cc-sev-warning', 'cc-att-warning']) assert.ok(css.includes(k), k);
  assert.match(read('views/overview.js'), /block\('Needs my attention'/);
  assert.match(read('views/overview.js'), /engineStrip\(ops, now\)/);
  assert.match(read('views/status.js'), /sendingStatusCard\(ctx\.sending, now\)/);
});

// ---------------------------------------------------------------------------------------------------- Step 875: weekly pull switched ON
test('with the real (ON) config the pull is judged from its heartbeats, a recent pull is live and raises no configuration warning, a pull older than 9 days is stale', () => {
  const live = view({ discovery: disc([hb('research', 'ok', 10), hb('pull', 'ok', 24 * 2)]) });
  assert.equal(tileOf(live, 'pull').state, 'live'); assert.equal(tileOf(live, 'pull').basis, 'database');
  assert.ok(!kinds(live).includes('config'), 'a pull after the setting date is expected when the pull is ON');
  assert.equal(tileOf(view({ discovery: disc([hb('research', 'ok', 10), hb('pull', 'ok', 24 * 10)]) }), 'pull').state, 'stale');
  assert.equal(tileOf(view({ discovery: disc([hb('research', 'ok', 10)]) }), 'pull').state, 'no_record');
});
