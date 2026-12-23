// Sent-folder archive status (Step 880-B): ONE read-only database call.
//
// It calls exactly one database function, get_mailbox_archive_status(), with NO arguments. That function only READS and the database
// re-checks that you are the allowlisted admin. It tells the Outgoing Email screens whether the Sent-folder copy of each sent email
// was made. This is a SEPARATE fact from "our sender submitted the message": an archive problem never changes whether an email was sent.
//
// Nothing here can change anything (no write, no send, no requeue; requeuing a parked archive is done in the Supabase SQL editor).
// A problem here is never fatal: the result says what went wrong, the Outgoing screens still draw, and the Sent-folder column says
// "unavailable". Nothing is guessed.

import { sb } from './supabaseClient.js';
import { OPERATIONS_READ_TIMEOUT_MS } from './config.js';
import { onSessionEnd } from './utilities/session.js';

const CACHE_MS = 60 * 1000;
const STATES = ['archived', 'pending', 'in_progress', 'failed', 'needs_review', 'paused', 'not_applicable'];

/**
 * Raw database answer -> { available: true, enabled, enabledFrom, byId: Map(messageId -> entry) } or { available: false, reason }.
 * entry: { state, reason, attempts, outcome, archivedAt, nextAttemptAt }. Anything unrecognised is dropped, never guessed.
 */
export function normalizeArchiveStatus(data, readAt) {
  const at = (readAt instanceof Date ? readAt : new Date()).toISOString();
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.ok !== true || !Array.isArray(data.rows)) return { available: false, reason: 'unreadable', readAt: at };
  const byId = new Map();
  data.rows.forEach((r) => {
    if (!r || typeof r !== 'object' || typeof r.message_id !== 'string' || STATES.indexOf(r.archive_state) === -1) return;
    byId.set(r.message_id, {
      state: r.archive_state,
      reason: typeof r.reason === 'string' && /^[a-z0-9_]{1,60}$/.test(r.reason) ? r.reason : null,
      attempts: Number.isInteger(r.attempts) && r.attempts >= 0 ? r.attempts : null,
      outcome: r.outcome === 'appended' || r.outcome === 'already_present' ? r.outcome : null,
      archivedAt: typeof r.archived_at === 'string' ? r.archived_at : null,
      nextAttemptAt: typeof r.next_attempt_at === 'string' ? r.next_attempt_at : null
    });
  });
  return { available: true, readAt: at, enabled: data.enabled === true, enabledFrom: typeof data.enabled_from === 'string' ? data.enabled_from : null, byId: byId };
}

/** Map a database error to a reason. Never exposes the raw message. 'not_installed' = migration 62 is not applied yet. */
export function archiveStatusReason(error) {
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
export async function readArchiveStatus(client, timeoutMs) {
  const limit = typeof timeoutMs === 'number' ? timeoutMs : OPERATIONS_READ_TIMEOUT_MS;
  const readAt = new Date();
  if (!client || typeof client.rpc !== 'function') return { available: false, reason: 'error', readAt: readAt.toISOString() };
  let timer = null;
  try {
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve({ timedOut: true }), limit); });
    const result = await Promise.race([client.rpc('get_mailbox_archive_status'), timeout]);
    if (result && result.timedOut) return { available: false, reason: 'timeout', readAt: readAt.toISOString() };
    if (result && result.error) {
      if (isAuthProblem(result.error)) { const e = new Error('Your session expired.'); e.authExpired = true; throw e; }
      return { available: false, reason: archiveStatusReason(result.error), readAt: readAt.toISOString() };
    }
    return normalizeArchiveStatus(result && result.data, readAt);
  } catch (err) {
    if (err && err.authExpired) throw err;
    return { available: false, reason: 'error', readAt: readAt.toISOString() };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

let cache = null; // { at, value }
let generation = 0; // bumped on sign-out: a read that was in flight then must not refill the cache

export function clearArchiveStatus() {
  cache = null;
  generation++;
}
onSessionEnd(clearArchiveStatus);

/** Cached for one minute; Refresh (router) and sign-out clear it. */
export async function getArchiveStatus(options) {
  const force = !!(options && options.force);
  if (cache && !force && Date.now() - cache.at < CACHE_MS) return cache.value;
  const started = generation;
  const value = await readArchiveStatus(sb);
  if (started === generation) cache = { at: Date.now(), value: value };
  return value;
}
