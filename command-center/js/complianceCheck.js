// Step 880-A: the complete outgoing message, with the compliance footer, BEFORE you approve it. ONE read-only database call.
//
// It calls exactly one database function, admin_compliance_check(p_body), which only READS. It returns which verified footer is on file and, for the text you give it,
// the COMPLETE message exactly as the database will store and send it (message + footer), whether the text is compliant as written, and the plain reason when it is not.
// The footer text (including the postal address) lives ONLY in the private database: it is not in this public repository and is shown here only to the signed-in admin.
//
// This is deliberately NOT part of actions.js (the only place the app can CHANGE anything). Nothing here writes, approves or sends. The database stays the authority:
// it adds the footer itself when a draft is saved and refuses to approve or send a message without it, whatever this screen shows.
// A problem here is never fatal: the result says what went wrong and the dialog still works (the database will still refuse an unsafe approval).

import { sb } from './supabaseClient.js';
import { OPERATIONS_READ_TIMEOUT_MS } from './config.js';

const str = (v) => (v === null || v === undefined ? '' : String(v));

/** Plain-language text for the reasons the database gives when it cannot add the footer. */
export const COMPOSE_REASON_TEXT = Object.freeze({
  footer_not_configured: 'The compliance footer has not been verified in the database yet, so no message can be saved, approved or sent.',
  other_footer_present: 'The message already ends with a different footer or contact block. Remove it: the verified footer is added for you.',
  footer_text_repeated: 'The footer text already appears inside the message. Remove it: the footer is added for you, once, at the end.',
  empty_body: 'The message is empty.'
});

/** Plain-language text for the checks the database makes on a stored message. */
export const CHECK_REASON_TEXT = Object.freeze({
  footer_missing: 'This message has no compliance footer. Save it (Edit draft, then Save) and the footer is added for you.',
  footer_not_current: 'This message carries an older footer. Save it again and the current footer replaces it.',
  footer_misplaced: 'The footer text is in the wrong place in this message.',
  footer_altered: 'This message contains a different or edited footer.',
  footer_duplicated: 'This message contains the footer more than once.',
  footer_not_configured: COMPOSE_REASON_TEXT.footer_not_configured
});

/**
 * Turn the raw database answer into a small checked object, or { available: false, reason }.
 * reason: 'not_installed' | 'denied' | 'timeout' | 'unreadable' | 'error'
 * footer.configured = false means the database has no verified footer: nothing can be drafted, approved or sent.
 */
export function normalizeCompliance(data, readAt) {
  const at = readAt instanceof Date ? readAt : new Date();
  if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.configured !== 'boolean') return { available: false, reason: 'unreadable', readAt: at.toISOString() };
  const f = data.footer && typeof data.footer === 'object' ? data.footer : null;
  const m = data.message && typeof data.message === 'object' ? data.message : null;
  const out = {
    available: true, readAt: at.toISOString(), configured: data.configured === true,
    footer: f ? { version: Number.isInteger(f.version) ? f.version : null, sha256: str(f.sha256).slice(0, 64), company: str(f.company).slice(0, 120), verifiedAt: str(f.verified_at).slice(0, 40) } : null,
    message: null
  };
  if (m) {
    const composeOk = m.compose_ok === true;
    out.message = {
      compliant: m.compliant_as_written === true,
      check: str(m.check).slice(0, 40),
      checkText: m.compliant_as_written === true ? '' : (CHECK_REASON_TEXT[str(m.check)] || str(m.check_text).slice(0, 300)),
      composeOk,
      composeText: composeOk ? '' : (COMPOSE_REASON_TEXT[str(m.compose_reason)] || 'The footer could not be added to this message (' + str(m.compose_reason).slice(0, 40) + ').'),
      fullBody: composeOk ? str(m.full_body) : '',
      wouldChange: composeOk ? m.would_change === true : null
    };
  }
  return out;
}

export function complianceReason(error) {
  const code = String((error && error.code) || '');
  const msg = String((error && error.message) || '');
  if (code === 'PGRST202' || (error && error.status === 404)) return 'not_installed';
  if (code === '42501' || /not authorized/i.test(msg)) return 'denied';
  return 'error';
}

function isAuthProblem(error) {
  const code = String((error && error.code) || '');
  return !!error && (error.status === 401 || code === 'PGRST301' || code === 'PGRST303' || /jwt/i.test(String(error.message || '')));
}

/** Read through the given client (a fake in the tests). body = null asks only for the footer record. Resolves; it only throws for a dead session (authExpired). */
export async function readCompliance(client, body, timeoutMs) {
  const limit = typeof timeoutMs === 'number' ? timeoutMs : OPERATIONS_READ_TIMEOUT_MS;
  const readAt = new Date();
  if (!client || typeof client.rpc !== 'function') return { available: false, reason: 'error', readAt: readAt.toISOString() };
  let timer = null;
  try {
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve({ timedOut: true }), limit); });
    const args = { p_body: body === null || body === undefined ? null : String(body) };
    const result = await Promise.race([client.rpc('admin_compliance_check', args), timeout]);
    if (result && result.timedOut) return { available: false, reason: 'timeout', readAt: readAt.toISOString() };
    if (result && result.error) {
      if (isAuthProblem(result.error)) { const e = new Error('Your session expired.'); e.authExpired = true; throw e; }
      return { available: false, reason: complianceReason(result.error), readAt: readAt.toISOString() };
    }
    return normalizeCompliance(result && result.data, readAt);
  } catch (err) {
    if (err && err.authExpired) throw err;
    return { available: false, reason: 'error', readAt: readAt.toISOString() };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** The one object the dialogs call. Tests replace .check; nothing is cached because every call is about the text on screen right now. */
export const compliance = { check: (body) => readCompliance(sb, body) };
