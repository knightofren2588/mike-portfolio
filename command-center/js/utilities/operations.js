// Operations view (Step 801): ONE place that turns what the Command Center can really see into
//   * five engine tiles   (Research, Weekly pull, Email sending, Replies, Follow-ups)
//   * extra "needs my attention" entries (businesses to verify, a stale send, a failing job, a configuration conflict)
// and hands the extra entries to utilities/insights.js, so there is still ONE ranked list and ONE set of next actions.
//
// RULES
//  - PURE and READ-ONLY: no database calls, no DOM, no network. Input is data the router already loaded for the signed-in admin.
//  - JSON-SAFE and DATA-MINIMAL: ids, public business names, labels, counts and timestamps only. No email address, phone, message
//    subject or body.
//  - HONEST. Every tile says WHERE its state comes from:
//        database    a record the database holds (a run heartbeat, the Gate 9 sending switch). Verified at the time it was read.
//        configured  a value typed into config.js. NOT verified: the browser cannot read GitHub settings or n8n.
//        evidence    history only (the newest email handed to the mail server, the newest reply recorded). History proves the past,
//                    never that anything is running now, so these tiles are "Not monitored".
//        none        nothing could be read.
//  - A quiet system is never called stale. "Stale" is used ONLY for a job that writes a heartbeat, past the documented limit.
//  - "Submitted" always means handed to our outgoing mail server (SMTP). Delivery to the recipient is never recorded and never claimed.

import { CONFIGURED_SETTINGS } from '../config.js';
import { healthOf, HEALTH_LIMITS, isAwaitingVerification } from './discovery.js';
import { buildHash, hrefDiscovery } from './query.js';
import { getInsights } from './insights.js';

export const STATES = Object.freeze({
  live:          { label: 'Live',          kind: 'ok',      help: 'A run record inside the documented limit proves it ran recently.' },
  enabled:       { label: 'Switched on',   kind: 'info',    help: 'The database setting allows it. That is a setting, not proof that anything is running.' },
  stale:         { label: 'Stale',         kind: 'warn',    help: 'It should have run, and its newest successful record is older than the limit.' },
  failing:       { label: 'Failing',       kind: 'danger',  help: 'Repeated failed runs are recorded.' },
  disabled:      { label: 'Disabled',      kind: 'neutral', help: 'Switched off on purpose. This is not a fault.' },
  unavailable:   { label: 'Unavailable',   kind: 'warn',    help: 'The information could not be read, so nothing is claimed.' },
  no_record:     { label: 'No record yet', kind: 'neutral', help: 'No run has been recorded.' },
  not_monitored: { label: 'Not monitored', kind: 'neutral', help: 'No data source exists, so only history is shown. History does not prove it is running now.' }
});

export const BASIS = Object.freeze({
  database:   'Verified from a database record',
  configured: 'Configured in config.js, not verified',
  evidence:   'History only, not live monitoring',
  none:       'Nothing could be read'
});

/** True when config.js says the weekly pull is switched off on purpose. A configured value, never a verified one. */
export function isPullConfiguredOff(configured) {
  const c = configured || CONFIGURED_SETTINGS;
  return !!(c && c.weeklyPull && c.weeklyPull.enabled === false);
}

export const TILE_ORDER = ['research', 'pull', 'sending', 'replies', 'followups'];

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

function ms(v) {
  if (!v) return null;
  const t = new Date(v).getTime();
  return Number.isNaN(t) ? null : t;
}
const ago = (diffMs) => (diffMs < HOUR ? 'moments ago' : diffMs < 48 * HOUR ? Math.round(diffMs / HOUR) + ' h ago' : Math.round(diffMs / DAY) + ' d ago');
const iso = (t) => (t === null || t === undefined ? null : new Date(t).toISOString());
const plural = (n, one, many) => (n === 1 ? one : many);
const maxOf = (arr) => { const v = arr.filter((x) => x !== null); return v.length ? Math.max.apply(null, v) : null; };

const EXECUTOR_TEXT = { github_actions: 'GitHub Actions', local: 'run by hand (local)' };
const executorText = (e) => (typeof e === 'string' && e ? (EXECUTOR_TEXT[e] || e.replace(/_/g, ' ')) : null);

export function sendingReasonText(reason) {
  switch (reason) {
    case 'not_installed': return 'The Gate 9 status function is not available in this database.';
    case 'denied': return 'This session is not authorized to read it (it must be your allowlisted admin account).';
    case 'timeout': return 'The read timed out.';
    case 'unreadable': return 'The database answered in a shape this screen does not recognise.';
    default: return 'The database could not be reached or returned an error.';
  }
}

function discoveryReasonText(d) {
  if (d && d.missing) return 'The discovery tables are not installed in this database.';
  if (d && d.timedOut) return 'The read timed out.';
  return 'The run records could not be read (this session may not be your allowlisted admin account, or the database could not be reached).';
}

const tile = (key, label, state, basis, headline, extra) => Object.assign({
  key: key, label: label, state: state, stateLabel: STATES[state].label, stateKind: STATES[state].kind,
  basis: basis, basisLabel: BASIS[basis], headline: headline, evidence: [], alerts: [], note: null, href: null, linkLabel: null
}, extra || {});

const ev = (label, at, text) => ({ label: label, at: iso(ms(at)), text: text || null });

// ---------- a scheduled job that writes a heartbeat (research, weekly pull) ----------
function heartbeatTile(opts) {
  // opts: key, label, k (kindHealth), now, limitHours, limitText, href, linkLabel, stuckClaims
  const nowMs = opts.now.getTime();
  const k = opts.k;
  const lastOkAt = k.lastOk ? ms(k.lastOk.started_at) : null;
  const ageH = lastOkAt === null ? null : (nowMs - lastOkAt) / HOUR;
  let state;
  let headline;
  if (!k.last) {
    state = 'no_record';
    headline = 'No ' + opts.noun + ' run has been recorded yet.';
  } else if (k.failuresSinceOk >= HEALTH_LIMITS.maxConsecutiveFailures) {
    state = 'failing';
    headline = k.failuresSinceOk + ' failed ' + plural(k.failuresSinceOk, 'run', 'runs') + ' in a row.';
  } else if (lastOkAt === null || ageH > opts.limitHours) {
    state = 'stale';
    headline = lastOkAt === null ? 'No successful ' + opts.noun + ' run is recorded.'
      : 'No successful ' + opts.noun + ' run for ' + (ageH >= 48 ? Math.floor(ageH / 24) + ' days' : Math.floor(ageH) + ' hours') + '.';
  } else {
    state = 'live';
    headline = 'Last successful ' + opts.noun + ' run is inside the ' + opts.limitText + ' limit.';
  }
  const t = tile(opts.key, opts.label, state, 'database', headline, { href: opts.href, linkLabel: opts.linkLabel });
  if (k.lastOk) t.evidence.push(ev('Last successful run', k.lastOk.started_at, executorText(k.lastOk.executor)));
  if (k.last && (!k.lastOk || k.last.started_at !== k.lastOk.started_at)) {
    t.evidence.push(ev('Latest run', k.last.started_at, k.last.status + (executorText(k.last.executor) ? ' · ' + executorText(k.last.executor) : '')));
  }
  if (state === 'live' && k.last && k.last.status === 'failed') {
    t.alerts.push('The most recent run failed' + (k.lastError ? ' (' + k.lastError + ')' : '') + '. An earlier run succeeded inside the limit, so this is not yet stale.');
  } else if ((state === 'stale' || state === 'failing') && k.lastError) {
    t.alerts.push('Latest failure note: ' + k.lastError);
  }
  if (state === 'stale') t.note = 'If you switched this job off on purpose, this is expected. The record cannot tell the difference.';
  if (opts.stuckClaims > 0) t.alerts.push(opts.stuckClaims + ' research ' + plural(opts.stuckClaims, 'claim has', 'claims have') + ' been open over 30 minutes. They are released automatically on the next run.');
  return t;
}

/**
 * @param input { snap, insights, discovery, sending, now, configured }
 *   insights   buildInsights() result WITHOUT operations input (the base)
 *   discovery  getOperationsDiscovery() result: { available, heartbeats, rows, missing?, timedOut? }
 *   sending    getSendingStatus() result: { available, sending, dailyCap, ... } or { available: false, reason }
 * @returns { tiles, extraAttention, sendingState, sources, generatedAt }
 */
export function buildOperations(input) {
  const now = input.now instanceof Date ? input.now : new Date();
  const nowMs = now.getTime();
  const snap = input.snap || {};
  const base = input.insights;
  const configured = input.configured || CONFIGURED_SETTINGS;
  const disc = input.discovery && typeof input.discovery === 'object' ? input.discovery : { available: false, heartbeats: [], rows: [] };
  const send = input.sending && typeof input.sending === 'object' ? input.sending : { available: false, reason: 'error' };
  const messages = snap.messages || [];
  const activities = snap.activities || [];
  const prospects = snap.prospects || [];

  const discAvailable = disc.available === true;
  const pullCfg = configured && configured.weeklyPull ? configured.weeklyPull : null;
  const pullOff = isPullConfiguredOff(configured);
  const health = discAvailable ? healthOf(disc.heartbeats || [], disc.rows || [], now, { skipPull: pullOff }) : null;

  const tiles = {};

  // ---------------- Research ----------------
  if (!discAvailable) {
    tiles.research = tile('research', 'Daily research', 'unavailable', 'none', discoveryReasonText(disc), { href: '#/discovery', linkLabel: 'Open Discovery' });
  } else {
    tiles.research = heartbeatTile({
      key: 'research', label: 'Daily research', k: health.research, now: now, noun: 'research',
      limitHours: HEALTH_LIMITS.maxResearchAgeHours, limitText: HEALTH_LIMITS.maxResearchAgeHours + '-hour',
      href: '#/discovery', linkLabel: 'Open Discovery', stuckClaims: health.stuckClaims || 0
    });
  }

  // ---------------- Weekly pull ----------------
  let pullConflict = null;
  if (pullOff) {
    const t = tile('pull', 'Weekly pull', 'disabled', 'configured', 'Switched off by configuration.', { href: '#/status', linkLabel: 'System Status' });
    t.evidence.push({ label: 'Setting', at: null, text: 'config.js says off (checked ' + pullCfg.setOn + '). ' + (pullCfg.note || '') });
    t.note = 'Not verified: GitHub repository settings cannot be read from this page. The state above is what config.js says, not what GitHub is doing.';
    if (discAvailable) {
      const pk = health.pull;
      if (pk.last) t.evidence.push(ev('Last recorded pull', pk.last.started_at, pk.last.status + (executorText(pk.last.executor) ? ' · ' + executorText(pk.last.executor) : '')));
      else t.evidence.push({ label: 'Last recorded pull', at: null, text: 'None recorded' });
      // A pull recorded AFTER the day config.js was last checked means config.js is out of date or something switched the pull on.
      const checkedEnd = ms(pullCfg.setOn + 'T23:59:59');
      const newer = (disc.heartbeats || []).filter((r) => r && r.kind === 'pull' && ms(r.started_at) !== null && checkedEnd !== null && ms(r.started_at) > checkedEnd)
        .sort((a, b) => ms(b.started_at) - ms(a.started_at))[0];
      if (newer) {
        pullConflict = newer;
        t.alerts.push('A weekly pull was recorded after ' + pullCfg.setOn + ', but config.js says the pull is off. Check the GitHub setting and update config.js.');
      }
    } else {
      t.evidence.push({ label: 'Run records', at: null, text: 'Unavailable, so a pull that ran anyway could not be detected.' });
    }
    tiles.pull = t;
  } else if (!discAvailable) {
    tiles.pull = tile('pull', 'Weekly pull', 'unavailable', 'none', discoveryReasonText(disc), { href: '#/discovery', linkLabel: 'Open Discovery' });
  } else {
    tiles.pull = heartbeatTile({
      key: 'pull', label: 'Weekly pull', k: health.pull, now: now, noun: 'pull',
      limitHours: HEALTH_LIMITS.maxPullAgeDays * 24, limitText: HEALTH_LIMITS.maxPullAgeDays + '-day',
      href: '#/discovery', linkLabel: 'Open Discovery', stuckClaims: 0
    });
  }

  // ---------------- Email sending ----------------
  const sentTimes = messages.map((m) => (m && (m.sent_at || m.status === 'sent') ? ms(m.sent_at) : null));
  const lastSubmitted = maxOf(sentTimes);
  const waitingCount = messages.filter((m) => m && m.status === 'approved' && m.approved === true && !m.sent_at).length;
  const submittedEv = lastSubmitted === null
    ? { label: 'Last email submitted to SMTP', at: null, text: 'None recorded' }
    : ev('Last email submitted to SMTP', iso(lastSubmitted), 'handed to our mail server; delivery to the recipient is not recorded');
  let sendingState = null;
  let stTile;
  if (!send.available) {
    stTile = tile('sending', 'Email sending', 'unavailable', 'none', 'Sending status could not be read. ' + sendingReasonText(send.reason), { href: '#/outgoing', linkLabel: 'Outgoing Email' });
    stTile.evidence.push(submittedEv);
    stTile.note = 'Nothing is assumed about whether sending is on. The older "published" flags in config.js are hand-set and are not used here.';
  } else if (send.sending === 'unknown') {
    stTile = tile('sending', 'Email sending', 'unavailable', 'none', 'The database returned a sending-switch value this screen does not recognise, so nothing is claimed.', { href: '#/outgoing', linkLabel: 'Outgoing Email' });
    stTile.evidence.push(submittedEv);
  } else if (send.sending === 'off') {
    sendingState = 'off';
    stTile = tile('sending', 'Email sending', 'disabled', 'database', 'Sending is switched off in the database.', { href: '#/outgoing', linkLabel: 'Outgoing Email' });
    stTile.evidence.push({ label: 'Switch read', at: send.readAt, text: 'off' + (send.dailyCap !== null ? ' · daily cap ' + send.dailyCap : '') });
    stTile.evidence.push(submittedEv);
    if (waitingCount > 0) stTile.alerts.push(waitingCount + ' approved ' + plural(waitingCount, 'message is', 'messages are') + ' waiting. ' + plural(waitingCount, 'It', 'They') + ' will not send while sending is off.');
  } else {
    sendingState = 'on';
    stTile = tile('sending', 'Email sending', 'enabled', 'database', 'Sending is switched on in the database.', { href: '#/outgoing', linkLabel: 'Outgoing Email' });
    stTile.evidence.push({ label: 'Switch read', at: send.readAt, text: 'on' + (send.dailyCap !== null ? ' · daily cap ' + send.dailyCap : '') });
    stTile.evidence.push(submittedEv);
    stTile.note = 'Whether the n8n sender is running is not monitored, and a recent send only shows it worked then.';
    if (send.dailyCap === 0) stTile.alerts.push('The daily cap is 0 in the database, so nothing can be sent.');
  }
  if (send.available && send.staleAuthorized > 0) {
    stTile.alerts.push(send.staleAuthorized + ' ' + plural(send.staleAuthorized, 'send was', 'sends were') + ' authorized over 30 minutes ago with no result recorded. Check the Sent folder before doing anything, and do not resend.');
  }
  tiles.sending = stTile;

  // ---------------- Replies ----------------
  const awaitingReplies = prospects.filter((p) => p && p.status === 'replied').length;
  const lastReply = maxOf(prospects.map((p) => ms(p && p.replied_at)).concat(activities.filter((a) => a && a.activity_type === 'reply_received').map((a) => ms(a.created_at))));
  const rt = tile('replies', 'Replies', 'not_monitored', 'evidence', 'Reply detection (n8n) is not monitored.', { href: '#/prospects?status=replied', linkLabel: 'Open replies' });
  rt.evidence.push({ label: 'Replies awaiting you', at: null, text: String(awaitingReplies) });
  rt.evidence.push(lastReply === null ? { label: 'Last reply recorded', at: null, text: 'None recorded' } : ev('Last reply recorded', iso(lastReply), 'in the database'));
  rt.note = 'A quiet inbox is not a fault, and a past reply does not prove the detector is running now. Replies the detector parks for manual review are not read by this screen.';
  tiles.replies = rt;

  // ---------------- Follow-ups ----------------
  const overdue = base && base.overdueFollowups ? base.overdueFollowups.count : 0;
  const nextDue = base && base.upcoming && base.upcoming.nextFollowups.items[0] ? base.upcoming.nextFollowups.items[0].at : null;
  const lastFollowup = maxOf(messages.map((m) => (m && (m.message_type === 'followup_1' || m.message_type === 'followup_2') && m.sent_at ? ms(m.sent_at) : null)));
  const ft = tile('followups', 'Follow-ups', 'not_monitored', 'evidence', 'The follow-up sender (n8n) is not monitored.', { href: '#/prospects?due=yes&sort=followup', linkLabel: 'Open follow-ups' });
  ft.evidence.push({ label: 'Overdue follow-ups', at: null, text: String(overdue) + ' (an estimate; n8n\'s own query is the authority)' });
  ft.evidence.push(nextDue ? ev('Next follow-up due', nextDue, null) : { label: 'Next follow-up due', at: null, text: 'None scheduled' });
  ft.evidence.push(lastFollowup === null ? { label: 'Last follow-up submitted to SMTP', at: null, text: 'None recorded' } : ev('Last follow-up submitted to SMTP', iso(lastFollowup), 'handed to our mail server; delivery is not recorded'));
  if (overdue > 0) ft.alerts.push(overdue + ' ' + plural(overdue, 'follow-up is', 'follow-ups are') + ' overdue.');
  tiles.followups = ft;

  // ---------------- extra attention entries (same shape as insights.js entries) ----------------
  const extra = [];
  const entry = (kind, severity, title, items, href, rule, actionLabel, count) => {
    const ats = items.map((i) => ms(i.at)).filter((x) => x !== null);
    const oldest = ats.length ? Math.min.apply(null, ats) : null;
    return { kind: kind, severity: severity, title: title, count: typeof count === 'number' ? count : items.length, oldestAt: iso(oldest), oldestAgeMs: oldest === null ? null : nowMs - oldest, href: href, rule: rule, items: items.slice(0, 5), actionLabel: actionLabel };
  };

  // Businesses researched and waiting for YOUR verification (a person must check; nothing is approved or contacted).
  const toVerify = (disc.rows || []).filter(isAwaitingVerification)
    .sort((a, b) => (ms(a.researched_at) === null ? 1 : ms(b.researched_at) === null ? -1 : ms(a.researched_at) - ms(b.researched_at)));
  if (discAvailable && toVerify.length) {
    extra.push(entry('verify', 'waiting',
      toVerify.length + ' researched ' + plural(toVerify.length, 'business awaits', 'businesses await') + ' your verification',
      toVerify.map((c) => ({ label: c.name || '(unnamed business)', detail: ms(c.researched_at) === null ? 'Researched' : 'Researched ' + ago(nowMs - ms(c.researched_at)), at: iso(ms(c.researched_at)), href: hrefDiscovery(c.id) })),
      buildHash(['discovery'], { stage: 'awaiting_verification' }),
      'Public-website research is done and nobody has verified the business. Nothing is approved, drafted or contacted from here.',
      'Verify ' + toVerify.length + ' researched ' + plural(toVerify.length, 'business', 'businesses')));
  }

  // A scheduled job that is failing or stale. The weekly pull counts only when it is NOT switched off.
  if (discAvailable) {
    const jobItems = [];
    [tiles.research, tiles.pull].forEach((t) => {
      if (t && (t.state === 'failing' || t.state === 'stale') && t.basis === 'database') {
        const lastOk = t.evidence.find((e) => e.label === 'Last successful run');
        jobItems.push({ label: t.label, detail: t.stateLabel + ': ' + t.headline, at: lastOk ? lastOk.at : null, href: '#/status', failing: t.state === 'failing' });
      }
    });
    if (jobItems.length) {
      const anyFailing = jobItems.some((i) => i.failing);
      extra.push(entry('research', anyFailing ? 'failure' : 'warning',
        jobItems.length + ' discovery ' + plural(jobItems.length, 'job needs', 'jobs need') + ' attention',
        jobItems.map((i) => ({ label: i.label, detail: i.detail, at: i.at, href: i.href })),
        '#/status', 'A scheduled job writes a run record. It is flagged when its newest successful record is past the documented limit or it failed ' + HEALTH_LIMITS.maxConsecutiveFailures + ' times in a row.',
        'Check ' + jobItems.map((i) => i.label.toLowerCase()).join(' and ')));
    }
  }

  // The database says a send was authorized long ago with no result. De-duplicated: if insights.js already lists scheduled messages
  // as "possibly stuck", that entry covers the same situation and this one is not added.
  const stuckAlready = base && base.needsAttention ? base.needsAttention.some((e) => e.kind === 'stuck') : false;
  if (send.available && send.staleAuthorized > 0 && !stuckAlready) {
    extra.push(entry('stale_send', 'failure',
      send.staleAuthorized + ' ' + plural(send.staleAuthorized, 'send was', 'sends were') + ' authorized with no result recorded',
      [{ label: 'Authorized over 30 minutes ago', detail: send.staleAuthorized + ' ' + plural(send.staleAuthorized, 'send', 'sends') + '. Check the Sent folder first; do not resend.', at: null, href: '#/outgoing' }],
      '#/outgoing', 'The database (Gate 9) reports authorized sends older than 30 minutes with no sent or failed result.',
      'Check ' + send.staleAuthorized + ' ' + plural(send.staleAuthorized, 'send', 'sends') + ' with no result', send.staleAuthorized));
  }

  if (pullConflict) {
    extra.push(entry('config', 'warning', 'config.js says the weekly pull is off, but a pull was recorded',
      [{ label: 'Weekly pull', detail: 'Recorded ' + pullConflict.status + ' run after ' + pullCfg.setOn, at: iso(ms(pullConflict.started_at)), href: '#/status' }],
      '#/status', 'A pull run record is newer than the day config.js was last checked, so the configured state may be out of date.',
      'Check the weekly pull setting'));
  }

  const sources = [
    { key: 'crm', label: 'CRM tables', ok: true, detail: null },
    { key: 'discovery', label: 'Discovery run records', ok: discAvailable, detail: discAvailable ? null : discoveryReasonText(disc) },
    { key: 'sending', label: 'Sending status (Gate 9)', ok: send.available === true && send.sending !== 'unknown', detail: send.available ? (send.sending === 'unknown' ? 'Unrecognised switch value.' : null) : sendingReasonText(send.reason) }
  ];

  return {
    tiles: TILE_ORDER.map((k) => tiles[k]),
    extraAttention: extra,
    sendingState: sendingState,
    sources: sources,
    generatedAt: now.toISOString()
  };
}

/**
 * The one call the screens make. Returns { ins, ops }:
 *   ins  the normal insights (needsAttention, nextActions, ...) with the operations entries merged in
 *   ops  the tiles and data-source notes
 */
export function buildOperationsView(input) {
  const now = input.now instanceof Date ? input.now : new Date();
  const baseIns = getInsights(input.snap, { now: now });
  const ops = buildOperations(Object.assign({}, input, { now: now, insights: baseIns }));
  const ins = getInsights(input.snap, { now: now, ops: { sendingState: ops.sendingState, extraAttention: ops.extraAttention } });
  return { ins: ins, ops: ops };
}
