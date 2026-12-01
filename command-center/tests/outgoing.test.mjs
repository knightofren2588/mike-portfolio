import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JS_DIR, load } from './helpers.mjs';

// All data below is fake (example.test addresses). No real recipient appears in any test.
const O = await load('utilities/outgoing.js');
const NOW = new Date('2026-12-01T20:00:00Z');
const iso = (minutesAgo) => new Date(NOW.getTime() - minutesAgo * 60000).toISOString();
const MSG = (over) => Object.assign({ id: 'm-1', prospect_id: 'p-1', message_type: 'initial', subject: 'Hello there', body: 'Line one\nLine two', status: 'draft', approved: false, scheduled_at: null, sent_at: null, created_at: iso(500) }, over || {});
const PROSPECT = { id: 'p-1', company_name: 'Example Hardware Co', contact_email: 'owner@example.test', contact_name: 'Pat' };
const snapOf = (messages, activities) => ({ messages, activities: activities || [], prospectsById: new Map([['p-1', PROSPECT]]) });
const ids = (entries) => ({ available: true, byId: new Map(entries || []), truncated: false });

test('statuses map to draft/pending, approved, uncertain, sent, failed and cancelled', () => {
  const key = (m) => O.outgoingState(m, NOW).key;
  assert.equal(key(MSG()), 'pending');
  assert.equal(key(MSG({ status: 'approved', approved: true })), 'approved');
  assert.equal(key(MSG({ status: 'scheduled', approved: true, scheduled_at: iso(2) })), 'uncertain');
  assert.equal(key(MSG({ status: 'sent', approved: true, sent_at: iso(10) })), 'sent');
  assert.equal(key(MSG({ status: 'failed', approved: true })), 'failed');
  assert.equal(key(MSG({ status: 'cancelled' })), 'cancelled');
  assert.equal(key(MSG({ status: 'something_new' })), 'other');
  assert.equal(O.outgoingState(MSG({ status: 'something_new' }), NOW).label, 'Something new');
});

test('an uncertain (scheduled) message is flagged as stuck only past the configured threshold', () => {
  assert.equal(O.outgoingState(MSG({ status: 'scheduled', scheduled_at: iso(2) }), NOW).stuck, false);
  const old = O.outgoingState(MSG({ status: 'scheduled', scheduled_at: iso(60) }), NOW);
  assert.equal(old.stuck, true);
  assert.equal(old.kind, 'danger');
  assert.equal(O.outgoingState(MSG({ status: 'scheduled', scheduled_at: null }), NOW).stuck, false, 'unknown age is never flagged');
});

test('SMTP submission and recipient-server acceptance are always separate, and acceptance is never "recorded"', () => {
  const sent = MSG({ status: 'sent', approved: true, sent_at: iso(10) });
  const ev = O.deliveryEvidence(sent, '<abc@mail.example.test>', []);
  assert.equal(ev.smtp.recorded, true);
  assert.equal(ev.smtp.providerId, '<abc@mail.example.test>');
  assert.equal(ev.recipient.recorded, false);
  assert.match(ev.recipient.headline, /Not recorded in the database/);
  assert.ok(Object.isFrozen(O.RECIPIENT_ACCEPTANCE));
  // every state: acceptance stays "not recorded"
  for (const m of [MSG(), MSG({ status: 'approved', approved: true }), MSG({ status: 'scheduled' }), MSG({ status: 'failed' }), sent]) {
    assert.equal(O.deliveryEvidence(m, '', []).recipient.recorded, false);
  }
  assert.equal(O.deliveryEvidence(MSG(), '', []).smtp.recorded, false);
  assert.match(O.deliveryEvidence(MSG({ status: 'failed' }), '', []).smtp.headline, /failed/i);
  assert.match(O.deliveryEvidence(MSG({ status: 'scheduled' }), '', []).smtp.detail, /Do not resend/);
});

test('a send settled by an administrator is labelled as such', () => {
  const sent = MSG({ status: 'sent', approved: true, sent_at: iso(10) });
  const acts = [{ id: 'a1', activity_type: 'initial_sent', created_at: iso(9), details: { outreach_message_id: 'm-1', resolved_by_admin: true } }];
  assert.match(O.deliveryEvidence(sent, 'id-1', acts).smtp.headline, /administrator/);
  assert.doesNotMatch(O.deliveryEvidence(sent, 'id-1', []).smtp.headline, /administrator/);
});

test('audit history = only activities that point at this message, oldest first; details may be JSON text', () => {
  const acts = [
    { id: 'a3', activity_type: 'initial_sent', created_at: iso(5), details: { outreach_message_id: 'm-1' } },
    { id: 'a1', activity_type: 'message_edited', created_at: iso(300), details: JSON.stringify({ outreach_message_id: 'm-1' }) },
    { id: 'a2', activity_type: 'message_approved', created_at: iso(100), details: { outreach_message_id: 'm-1' } },
    { id: 'x', activity_type: 'message_approved', created_at: iso(90), details: { outreach_message_id: 'm-OTHER' } },
    { id: 'y', activity_type: 'email_sent', created_at: iso(80), details: null }
  ];
  assert.deepEqual(O.activitiesForMessage(acts, 'm-1').map((a) => a.id), ['a1', 'a2', 'a3']);
  assert.deepEqual(O.activitiesForMessage([], 'm-1'), []);
  assert.deepEqual(O.activitiesForMessage(null, 'm-1'), []);
});

test('rows are newest first; search matches recipient, company, subject, status and Message-ID; filter by status', () => {
  const messages = [
    MSG({ id: 'm-1', subject: 'Alpha offer', status: 'sent', approved: true, sent_at: iso(10) }),
    MSG({ id: 'm-2', subject: 'Beta draft', created_at: iso(5) }),
    MSG({ id: 'm-3', subject: 'Gamma failure', status: 'failed', approved: true, created_at: iso(50) })
  ];
  const rows = O.buildOutgoingRows(snapOf(messages), ids([['m-1', '<xyz-789@mail.example.test>']]), NOW);
  assert.deepEqual(rows.map((r) => r.message.id), ['m-2', 'm-1', 'm-3']);
  assert.deepEqual(O.filterRows(rows, '', 'OWNER@example.test').length, 3, 'recipient search is case-insensitive');
  assert.deepEqual(O.filterRows(rows, '', 'beta').map((r) => r.message.id), ['m-2']);
  assert.deepEqual(O.filterRows(rows, '', 'xyz-789').map((r) => r.message.id), ['m-1'], 'Message-ID is searchable');
  assert.deepEqual(O.filterRows(rows, '', 'example hardware alpha').map((r) => r.message.id), ['m-1'], 'all words must match');
  assert.deepEqual(O.filterRows(rows, 'failed', '').map((r) => r.message.id), ['m-3']);
  assert.deepEqual(O.filterRows(rows, 'sent', 'zzz'), []);
  assert.equal(O.stateCounts(rows).get('sent'), 1);
});

test('a missing prospect or an unreadable Message-ID never breaks the rows', () => {
  const snap = { messages: [MSG({ prospect_id: 'gone' })], activities: [], prospectsById: new Map() };
  const rows = O.buildOutgoingRows(snap, { available: false, byId: new Map() }, NOW);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].prospect, null);
  assert.equal(rows[0].providerId, '');
  assert.equal(O.matchesSearch(rows[0], 'hello'), true);
  assert.equal(O.providerIdOf(null, 'm-1'), '');
});

// ---------- static safety of the new feature ----------
const read = (rel) => fs.readFileSync(JS_DIR + rel, 'utf8');
const code = (rel) => read(rel).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
const NEW_FILES = ['utilities/outgoing.js', 'views/outgoing.js', 'views/outgoingDetail.js'];

test('the new screens cannot write: no actions/modal import, no table write, rpc, fetch or HTML sink', () => {
  for (const f of NEW_FILES) {
    const src = code(f);
    assert.doesNotMatch(src, /\.(insert|update|upsert|delete|rpc)\(|fetch\(|XMLHttpRequest|sendBeacon|innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|localStorage|sessionStorage/, f);
    assert.doesNotMatch(src, /from '\.\.?\/(\.\.\/)?(actions|modal)\.js'/, f + ' must not import the write layer');
    assert.doesNotMatch(src, /\bsb\b|supabase/i, f + ' must not talk to the database directly');
  }
});

test('the Message-ID loader is one read-only select and the snapshot still does not carry provider ids', () => {
  const api = read('api.js');
  const fn = /export async function getProviderMessageIds[\s\S]*?\n}\n/.exec(api)[0];
  assert.match(fn, /selectAll\('outreach_messages', 'id,provider_message_id'/);
  assert.doesNotMatch(fn, /\.(insert|update|upsert|delete|rpc)\(/);
  const cols = /const MESSAGE_COLUMNS = \[([\s\S]*?)\]/.exec(api)[1];
  assert.doesNotMatch(cols, /provider_message_id/);
  assert.equal((api.match(/\.rpc\(/g) || []).length, 0, 'api.js still has no rpc call');
});

test('the screen is reachable: route, detail route, navigation entry, loader and a stylesheet rule for each new class', async () => {
  const router = code('router.js');
  assert.match(router, /outgoing: \{ view: outgoing, detail: outgoingDetail \}/);
  assert.match(router, /r\.name === 'outgoing'\) && r\.segments\[1\]/);
  assert.match(router, /ctx\.providerIds = await getProviderMessageIds\(\)/);
  const { NAV, navEntry } = await load('components/shell.js');
  assert.deepEqual(navEntry('outgoing'), { group: 'Activity', label: 'Outgoing Email' });
  assert.ok(NAV.length >= 4);
  const css = fs.readFileSync(new URL('../assets/cc.css', import.meta.url), 'utf8');
  for (const name of ['cc-textblock-full', 'cc-mono', 'cc-timeline']) assert.ok(css.includes('.' + name), name);
  for (const f of ['views/outgoing.js', 'views/outgoingDetail.js']) {
    const used = (read(f).match(/class: '([^']+)'/g) || []).flatMap((m) => /'([^']+)'/.exec(m)[1].split(' '));
    for (const cls of used) assert.ok(css.includes('.' + cls), f + ' uses class ' + cls + ' with no CSS rule');
  }
});

test('the screens and helpers never claim delivery or recipient acceptance', () => {
  for (const f of NEW_FILES) assert.doesNotMatch(code(f), /['"`][^'"`\n]*\b(delivered to|was delivered|accepted by the recipient)\b/i, f);
  const ev = O.deliveryEvidence(MSG({ status: 'sent', sent_at: iso(1) }), 'id', []);
  assert.doesNotMatch(JSON.stringify(ev.smtp), /delivered|accepted by the recipient/i);
});
