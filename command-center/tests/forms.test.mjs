// Step 873: the review forms are actually BUILT and OPENED here (not just validated), through the real dom.js h() allow-list and modal.js.
// This is the test that was missing: the "Record an e-mail I sent by hand" form used an attribute (min) that dom.js refuses, so clicking
// the button threw and no form appeared. Nothing here touches a network; the database calls are never reached.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { JS_DIR } from './helpers.mjs';
import { installFakeDom, resetPage } from './fakeDom.mjs';

const doc = installFakeDom();   // must come before the app modules are imported
const { load } = await import('./helpers.mjs');
const review = await load('views/discoveryReview.js');
const util = await load('utilities/review.js');
const modal = await load('modal.js');
const { h } = await load('dom.js');

const flashes = [];
const ctx = { flash: (kind, text) => flashes.push({ kind, text }), reload() {}, sessionExpired() {} };
const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const FORBIDDEN_ATTR = /^(on.+|style|src|srcdoc|action|formaction|srcset)$/i;

test.beforeEach(() => { modal.closeActiveModal(); resetPage(doc); });

// ---- fixtures ----
const staker = { id: 'p-staker', company_name: 'Staker Test Co', status: 'sent', followup_count: 0, first_contact_at: '2026-12-01T15:00:00Z', do_not_contact: false };
const cand = { id: 'c-1', name: 'Example Plumbing', website: 'https://example.test', city: 'Columbus', state: 'OH', crm_status: 'clear', research_status: 'done', research_run_sha256: 'a'.repeat(64) };
const idn = { usable: true, state: 'match' };

const page = (nodes) => { nodes.forEach((n) => n && doc.body.appendChild(n)); return doc.body; };
const buttonNamed = (re) => doc.body.querySelectorAll('button').find((b) => re.test(b.textContent));
const openDialog = () => doc.body.querySelector('.cc-modal');
const dialogTitle = () => openDialog().querySelector('h2').textContent;
const dialogButton = (label) => openDialog().querySelectorAll('button').find((b) => b.textContent === label);

/** Every element on the page: attributes are all of a kind the page's security rules permit, and nothing CSP would refuse was created. */
function assertCspClean(label) {
  const bad = [];
  for (const el of doc.body.descendants()) for (const name of el.attributes.keys()) if (FORBIDDEN_ATTR.test(name)) bad.push(label + ': <' + el.tagName.toLowerCase() + ' ' + name + '>');
  assert.deepEqual(bad, []);
  assert.deepEqual(doc.cspViolations, [], label + ': inline <style> or style="" would be refused by style-src \'self\'');
}

test('REGRESSION: the "Record an e-mail I sent by hand" button opens its form (it used to throw "Blocked attribute: min")', () => {
  assert.equal(util.nextManualStep(staker), 'followup_1');
  const panel = review.manualContactPanel(staker, ctx, false);
  assert.ok(panel, 'the panel exists for a prospect whose first follow-up can be recorded');
  page([panel]);
  const open = buttonNamed(/^Record an e-mail I sent by hand/);
  assert.ok(open, 'the button is on the page');
  assert.doesNotThrow(() => open.click());
  assert.ok(openDialog(), 'the form appeared');
  assert.equal(dialogTitle(), 'Record an e-mail you sent by hand');
  assert.match(openDialog().textContent, /Staker Test Co/);
  assert.match(openDialog().textContent, /first follow-up/);
  assertCspClean('manual-contact form');
});

test('manual-contact form: date field is a real date input bounded above by today, prefilled with today; Record starts enabled', () => {
  review.openManualContactDialog(staker, ctx);
  const date = doc.body.querySelector('#cc-m-date');
  assert.equal(date.getAttribute('type'), 'date');
  assert.equal(date.getAttribute('max'), today());
  assert.equal(date.value, today());
  assert.ok(doc.body.querySelector('#cc-m-note'), 'the optional note box is there');
  assert.equal(dialogButton('Record it').disabled, false);
  assert.equal(dialogButton('Cancel').disabled, false);
});

test('manual-contact form: the lower bound lives in the validator, so a date before 2025 or in the future disables Record with a reason', () => {
  review.openManualContactDialog(staker, ctx);
  const date = doc.body.querySelector('#cc-m-date');
  const record = dialogButton('Record it');
  const note = openDialog().querySelector('.cc-counter');

  date.value = '2024-12-31'; date.dispatch('input');
  assert.equal(record.disabled, true);
  assert.match(note.textContent, /too far back/);

  date.value = '2999-01-01'; date.dispatch('input');
  assert.equal(record.disabled, true);
  assert.match(note.textContent, /future/);

  date.value = '2026-12-08'; date.dispatch('input');
  assert.equal(record.disabled, false);
  assert.match(note.textContent, /Ready to record/);
});

test('manual-contact form: Cancel closes it and puts the page back; opening it records nothing', () => {
  review.openManualContactDialog(staker, ctx);
  assert.ok(openDialog());
  dialogButton('Cancel').click();
  assert.equal(openDialog(), null);
  assert.equal(doc.body.classList.contains('cc-modal-open'), false);
  assert.deepEqual(flashes, []);
});

test('no manual-contact panel (so no button) for a business that must not be recorded against', () => {
  assert.equal(review.manualContactPanel(staker, ctx, true), null, 'blocked (do-not-contact or suppressed)');
  assert.equal(review.manualContactPanel({ ...staker, status: 'replied' }, ctx, false), null);
  assert.equal(review.manualContactPanel({ ...staker, status: 'followup_1', followup_count: 2 }, ctx, false), null, 'nothing follows');
});

test('Verify: the discovery page button opens the verify form with its fields, and nothing is pre-ticked', () => {
  page(review.reviewPanels(cand, ctx, { link: null, phase: 'qualified', identity: idn, findings: [], contact: null }));
  assert.doesNotThrow(() => buttonNamed(/^Verify this business/).click());
  assert.equal(dialogTitle(), 'Verify this business');
  for (const id of ['#cc-v-email', '#cc-v-source', '#cc-v-evidence', '#cc-v-facts', '#cc-v-attest']) assert.ok(doc.body.querySelector(id), id);
  assert.equal(doc.body.querySelector('#cc-v-attest').checked, false, 'the attestation is never ticked for you');
  assertCspClean('verify form');
});

test('Not a fit: the discovery page button opens the dismiss form', () => {
  page(review.reviewPanels(cand, ctx, { link: null, phase: 'qualified', identity: idn, findings: [], contact: null }));
  assert.doesNotThrow(() => buttonNamed(/^Not a fit/).click());
  assert.equal(dialogTitle(), 'Mark as not a fit?');
  assert.ok(doc.body.querySelector('#cc-x-reason'));
  assertCspClean('dismiss form');
});

test('Write the first message: for a verified business the button opens the draft form bound to the research run shown', () => {
  const link = { prospect: { id: 'p-1' }, messages: [], suppressed: false };
  page(review.reviewPanels(cand, ctx, { link, phase: 'verified', identity: idn, findings: [], contact: null }));
  assert.doesNotThrow(() => buttonNamed(/^Write the first message/).click());
  assert.equal(dialogTitle(), 'Write the first message');
  assert.ok(doc.body.querySelector('#cc-d-subject'));
  assert.ok(doc.body.querySelector('#cc-d-body'));
  assert.match(openDialog().textContent, new RegExp('a'.repeat(12)), 'the run it is bound to is shown');
  assertCspClean('draft form');
});

test('Restore: a dismissed business shows the restore button (no form to open)', () => {
  page(review.reviewPanels({ ...cand, dismissed_at: '2026-12-02T00:00:00Z', dismissed_reason: 'closed' }, ctx, { link: null, phase: 'qualified', identity: idn, findings: [], contact: null }));
  assert.ok(buttonNamed(/^Restore to the list/));
  assertCspClean('restore panel');
});

test('opening dialogs one after another leaves exactly one open, and every one is CSP-clean', () => {
  review.openManualContactDialog(staker, ctx); assertCspClean('1');
  review.openDismissDialog(cand, ctx); assertCspClean('2');
  review.openVerifyDialog(cand, ctx, util.evidenceOf(cand, null, null)); assertCspClean('3');
  review.openDraftDialog(cand, [], ctx); assertCspClean('4');
  assert.equal(doc.body.querySelectorAll('.cc-modal').length, 1);
});

test('dom.js still refuses attributes that could carry script, styling, outside content or a form target', () => {
  for (const attr of ['onclick', 'onerror', 'style', 'src', 'srcdoc', 'formaction', 'action']) {
    assert.throws(() => h('div', { [attr]: 'x' }), /Blocked attribute/, attr);
  }
  assert.throws(() => h('a', { href: 'https://example.test' }), /Blocked href/);
  assert.doesNotThrow(() => h('input', { type: 'date', max: '2026-12-08' }));
});

test('CSP is unchanged and strict: no unsafe-inline, no unsafe-eval, styles and scripts only from this folder', () => {
  const html = fs.readFileSync(path.resolve(JS_DIR, '../index.html'), 'utf8');
  const csp = (html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/) || [])[1];
  assert.ok(csp, 'the policy is present');
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|\*/);
  assert.match(csp, /script-src 'self'(;|$)/);
  assert.match(csp, /style-src 'self'(;|$)/);
  assert.match(csp, /default-src 'none'/);
  assert.doesNotMatch(html, /<style|style=/i, 'no inline styles in the page itself');
});
