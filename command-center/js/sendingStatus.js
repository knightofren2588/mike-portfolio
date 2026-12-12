// Gate 9 sending status: ONE read-only database call.
//
// It calls exactly one database function, get_sending_status(), with NO arguments. That function only READS: it returns the sending
// switch, the daily cap and four counts. It changes nothing, and the database re-checks that you are the allowlisted admin
// (anyone else gets "Not authorized"). The browser sends no data and receives no secret, address or message text.
//
// This is deliberately NOT part of actions.js. actions.js is the only place the app can CHANGE anything and it stays limited to the
// three approval functions. The pause / resume / revoke / resolve functions of Gate 9 are not called anywhere in this app.
//
// A problem here is never fatal: the result says what went wrong and the rest of the page still draws. Nothing is guessed: if the
// switch value is not exactly 'true' or 'false', the state is reported as unrecognised, not assumed.

import { sb } from './supabaseClient.js';
import { OPERATIONS_READ_TIMEOUT_MS } from './config.js';
import { onSessionEnd } from './utilities/session.js';
import { windowOf, stuckSendsOf, inFlightSendsOf, senderTypesOf } from './utilities/communication.js';

const CACHE_MS = 60 * 1000;

function toCount(v) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

/**
 * Turn the raw database answer into a small checked object, or { available: false, reason }.
 * reason: 'not_installed' | 'denied' | 'timeout' | 'unreadable' | 'error'
 */
export function normalizeSendingStatus(data, readAt) {
  const at = readAt instanceof Date ? readAt : new Date();
  if (!data || typeof data !== 'object' || Array.isArray(data) || !data.control || typeof data.control !== 'object') {
    return { available: false, reason: 'unreadable', readAt: at.toISOString() };
  }
  const sw = data.control.sending_enabled;
  return {
    available: true,
    readAt: at.toISOString(),
    // 'on' / 'off' only when the database says exactly 'true' / 'false'; anything else is 'unknown' and is never treated as on or off.
    sending: sw === 'true' ? 'on' : sw === 'false' ? 'off' : 'unknown',
    dailyCap: toCount(data.control.daily_send_cap),
    leaseMinutes: toCount(data.control.claim_lease_minutes),
    approvedWaiting: toCount(data.approved_waiting),
    scheduled: toCount(data.scheduled),
    authorizedInFlight: toCount(data.authorized_in_flight),
    staleAuthorized: toCount(data.stale_authorized),
    // Step 876-A (migration 58). Absent on a database that does not have it yet: window null, no stuck sends, no types.
    window: windowOf(data.window),
    stuckSends: stuckSendsOf(data.stuck_sends),
    inFlightSends: inFlightSendsOf(data.in_flight_sends),
    claimedWaiting: toCount(data.claimed_waiting),
    senderTypes: senderTypesOf(data.sender_types_enabled),
    hasWindowFeature: Object.prototype.hasOwnProperty.call(data, 'window')
  };
}

/** Map a database error to a reason. Never exposes the raw message. */
export function sendingStatusReason(error) {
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

/** Read through the given client (a fake in the tests). Resolves; it only throws for a dead session (authExpired). */
export async function readSendingStatus(client, timeoutMs) {
  const limit = typeof timeoutMs === 'number' ? timeoutMs : OPERATIONS_READ_TIMEOUT_MS;
  const readAt = new Date();
  if (!client || typeof client.rpc !== 'function') return { available: false, reason: 'error', readAt: readAt.toISOString() };
  let timer = null;
  try {
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve({ timedOut: true }), limit); });
    const result = await Promise.race([client.rpc('get_sending_status'), timeout]);
    if (result && result.timedOut) return { available: false, reason: 'timeout', readAt: readAt.toISOString() };
    if (result && result.error) {
      if (isAuthProblem(result.error)) { const e = new Error('Your session expired.'); e.authExpired = true; throw e; }
      return { available: false, reason: sendingStatusReason(result.error), readAt: readAt.toISOString() };
    }
    return normalizeSendingStatus(result && result.data, readAt);
  } catch (err) {
    if (err && err.authExpired) throw err;
    return { available: false, reason: 'error', readAt: readAt.toISOString() };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

let cache = null; // { at, value }
let generation = 0; // bumped on sign-out: a read that was in flight then must not refill the cache

export function clearSendingStatus() {
  cache = null;
  generation++;
}
onSessionEnd(clearSendingStatus);

/** Cached for one minute; Refresh (router) and sign-out clear it. */
export async function getSendingStatus(options) {
  const force = !!(options && options.force);
  if (cache && !force && Date.now() - cache.at < CACHE_MS) return cache.value;
  const started = generation;
  const value = await readSendingStatus(sb);
  if (started === generation) cache = { at: Date.now(), value: value };
  return value;
}
