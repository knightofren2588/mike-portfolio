// Step 880-A: shows the COMPLETE message (your text + the verified compliance footer) exactly as the database will store and send it, before you save or approve.
// Text only (textContent): nothing from the database or the message is ever parsed as HTML. The footer itself is never written in this app: the database adds it.
import { h } from '../dom.js';
import { compliance } from '../complianceCheck.js';

const WAIT_MS = 450;

/**
 * footerPreview({ getBody, intro }) -> { el, refresh(), last() }
 *   getBody()  the text currently on screen
 *   onResult(r) is called after each check with the normalised answer, or { available:false } (use it to enable or disable a button)
 * Stale answers are dropped: only the newest request may draw.
 */
export function footerPreview(options) {
  const getBody = options.getBody, onResult = options.onResult || (() => {});
  const status = h('p', { class: 'cc-muted' });
  const pre = h('pre', { class: 'cc-pre' });
  const el = h('div', { class: 'cc-footer-preview' },
    h('h4', { text: options.title || 'The complete message, as it will be sent' }),
    options.intro ? h('p', { class: 'cc-muted', text: options.intro }) : null, status, pre);
  let seq = 0, timer = null, latest = null;

  function draw(r) {
    latest = r;
    pre.textContent = '';
    if (!r || !r.available) {
      status.textContent = 'The footer check is not available right now' + (r && r.reason === 'not_installed' ? ' (the footer migration is not installed yet)' : '') + '. The database still checks every approval and every send.';
      return;
    }
    if (!r.configured) { status.textContent = 'No compliance footer has been verified in the database yet, so a message cannot be saved, approved or sent.'; return; }
    const f = r.footer, m = r.message;
    const head = 'Verified footer on file: version ' + (f && f.version !== null ? f.version : '?') + (f && f.company ? ' · ' + f.company : '') + '. ';
    if (!m) { status.textContent = head; return; }
    if (!m.composeOk) { status.textContent = head + m.composeText; return; }
    // approve mode: the text on screen is the STORED message. A message that is not compliant is shown exactly as stored (never as it would look with a footer added): it cannot be approved.
    if (options.mode === 'approve' && !m.compliant) {
      pre.textContent = getBody();
      status.textContent = head + 'THIS MESSAGE CANNOT BE APPROVED: ' + (m.checkText || 'it does not end with the verified footer.') + ' The text below is exactly what is stored. Close this window, choose Edit and save it: the database adds the verified footer. Then approve it.';
      return;
    }
    pre.textContent = m.fullBody;
    status.textContent = head + (m.compliant ? 'This message already ends with it, once.' : m.wouldChange ? 'It is added for you at the end when you save. This is the complete text that will be stored and sent.' : m.checkText);
  }

  async function run() {
    const mine = ++seq;
    let r;
    try { r = await compliance.check(getBody()); } catch (e) { r = { available: false, reason: 'error' }; }
    if (mine !== seq) return;
    draw(r); onResult(r);
  }
  function refresh(immediate) {
    if (timer) clearTimeout(timer);
    status.textContent = 'Checking the footer…';
    if (immediate) { run(); return; }
    timer = setTimeout(run, WAIT_MS);
  }
  return { el, refresh, last: () => latest };
}

/** True when this answer means "do not approve / do not save as it is": the database has a footer on file and this text is not acceptable. Unknown (unavailable) is NOT a block: the database decides. */
export function footerBlocks(r) {
  if (!r || !r.available) return false;
  if (!r.configured) return true;
  const m = r.message;
  return !!m && !m.composeOk;
}

/** Approve gate: the stored message must already end with the current footer, once. */
export function approveBlocks(r) {
  if (!r || !r.available) return false;
  if (!r.configured) return true;
  const m = r.message;
  return !!m && !m.compliant;
}
