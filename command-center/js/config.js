// Command Center configuration.
//
// PUBLIC VALUES ONLY. This folder is served from a public GitHub repository.
// NEVER put a service_role key, an sb_secret_ key, an SMTP/IMAP password, an n8n
// credential, or any other privileged secret in this file (or anywhere in this folder).
//
// The publishable key is safe to publish: on its own it can do nothing, because every CRM
// table has Row Level Security enabled and only a signed-in user on the admin allowlist can read.

export const SUPABASE_URL = 'https://nunrppmwdhlcopcugfnj.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_7PDtoyDBRHw1S1Lt1R8eHQ_n_lTiigi';

// Where the login session is kept. sessionStorage = cleared when the tab is closed.
export const STORAGE_KEY = 'stark-cc-auth';

// Automatic sign-out after this much inactivity.
export const IDLE_TIMEOUT_MS = 30 * 60 * 1000;

// Safety limits for the read-only data loader (see api.js).
export const PAGE_SIZE = 1000;
export const MAX_ROWS_PER_TABLE = 5000;

// Mirrors the limits enforced inside the database functions (the database is the real check).
export const LIMITS = { subject: 300, body: 20000, reason: 1000 };

// Which message types have an n8n SENDER workflow, and whether YOU have marked it as published.
//
// Command Center cannot see n8n. It does not detect whether any workflow is built, published or running.
// This table is manual information that you maintain, and the screens word it that way ("according to
// config.js"). It is used ONLY to warn that an approved message may wait because nothing is set up to send it.
//
//   workflow   the name shown in warnings
//   supported  true when that workflow is built to send this message type (a capability fact, from the workflow's design and its tests)
//   tested     optional short note on a successful test (shown on System Status)
//   published  YOUR declaration that the workflow is published/running in n8n (set it yourself). Command Center cannot see n8n, so it NEVER
//              independently verifies this: every screen words it "according to Command Center configuration".
//   note       optional extra sentence shown in the warning
//
// "Supported" and "published" are two different things: supported = the Unified Sender can send this type; published = what you say is live.
// A message type with no entry (or null) means "no sender workflow configured for this type".
// Step 880-A: corrected. The older entries described the legacy sender workflows as waiting to be published, and a footer that the sender was
// going to add. Neither is true any more: the one sender in use is the Gate 9 Unified Sender (it sends the exact
// approved text and adds nothing to it), and the compliance footer is part of the message itself, added by the DATABASE when a draft is saved and checked again
// at approval and at send. The Unified Sender supports Initial, Follow-Up 1 and Follow-Up 2 (Follow-Up 2 was successfully tested on 2026-12-14).
// Whether anything is actually sent is decided by the database (sending switch, daily cap and a sending window you open), not by this flag.
// Keep the flags below in line with n8n yourself; this screen cannot see n8n.
export const SENDER_WORKFLOWS = {
  initial: {
    workflow: 'Unified Sender',
    supported: true,
    published: true,
    note: 'It sends only approved messages, only inside a sending window you open, and adds nothing to the text. The compliance footer is already part of the approved message.'
  },
  followup_1: {
    workflow: 'Unified Sender',
    supported: true,
    published: true,
    note: 'The same sender handles the first follow-up. The compliance footer is already part of the approved message.'
  },
  followup_2: {
    workflow: 'Unified Sender',
    supported: true,
    tested: 'Follow-Up 2 was successfully tested on 2026-12-14.',
    published: true,
    note: 'The same sender handles the second follow-up. The compliance footer is already part of the approved message.'
  }
};

// Lead score colour bands for the score badge (0-100). Display only.
export const LEAD_SCORE_BANDS = { high: 70, medium: 40 };

// Prospects page: rows rendered at a time before "Show more".
export const PROSPECT_PAGE_SIZE = 50;

// =====================================================================================================
// Phase 3B: operations intelligence (Overview, System Status, and the future Stark AI layer)
// =====================================================================================================

// Thresholds and ordering for the "Needs attention" and system-health logic.
// A threshold of null means OFF. Nothing is flagged by elapsed time alone unless you turn it on here.
export const ATTENTION = {
  // status = 'scheduled' is the claim / in-flight state immediately before an email send, and a working sender
  // clears it within seconds. A scheduled message whose scheduled_at is older than this is treated as a system
  // exception ("may be stuck"). This relies on scheduled_at holding the CLAIM time. If scheduled_at is empty the
  // age is unknown, and the message is shown as in flight without being flagged.
  scheduledStuckMinutes: 15,

  // OFF: an approved message waiting for a sender that is intentionally not published is expected, not a fault.
  approvedWaitingWarnMinutes: null,

  // OFF: no reliable production schedule exists yet, so a quiet automation is never called stale.
  evidenceStaleHours: null,

  // Ranked next actions and the order of the Needs Attention cards (highest priority first).
  // 'stale_send', 'verify' and 'research' come from the Operations layer (utilities/operations.js).
  nextActionOrder: ['replies', 'failed', 'stuck', 'stale_send', 'drafts', 'verify', 'overdue', 'review', 'research', 'config', 'waiting'],
  nextActionCount: 3,

  listLimit: 5,            // items shown per list on the dashboards
  recentActivityLimit: 8,  // newest CRM events on the Overview
  noiseActivityTypes: []   // activity types to hide from "Recent activity" (none by default)
};

// The automations shown under System Health / System Status.
// Command Center cannot see n8n: "published" is YOUR setting, and every screen words it "according to Command Center
// configuration". For sender systems the flag comes from SENDER_WORKFLOWS above (one source of truth). For the other
// systems it is set here: true / false, or null = not tracked.
export const AUTOMATION_SYSTEMS = [
  {
    key: 'initial_sender', label: 'Unified Sender (first emails)', kind: 'sender', messageTypes: ['initial'],
    capability: 'Sends approved first-contact (initial) messages, one claim at a time, only inside a sending window you open.',
    evidenceActivityTypes: ['initial_sent', 'initial_send_failed']
  },
  {
    key: 'followup_sender', label: 'Unified Sender (follow-ups)', kind: 'sender', messageTypes: ['followup_1', 'followup_2'],
    capability: 'Sends approved first and second follow-ups through the same sender (Follow-Up 2 was successfully tested on 2026-12-14). Supported message types are shown separately from live publication, which Command Center cannot verify.',
    evidenceActivityTypes: ['followup_1_sent', 'followup_2_sent', 'followup_1_send_failed', 'followup_2_send_failed'],
    includesOverdueFollowups: true
  },
  {
    key: 'reply_detection', label: 'Reply Detection', kind: 'replies', published: true,
    capability: 'Detects prospect replies and updates the prospect.',
    evidenceActivityTypes: ['reply_received']
  },
  {
    key: 'intake', label: 'Prospecting / Intake', kind: 'intake', published: null,
    capability: 'Finds and researches prospects, and drafts outreach for your review.',
    evidenceActivityTypes: []
  }
];

// =====================================================================================================
// Operations view (Step 801): settings that YOU keep by hand because the browser cannot read them
// =====================================================================================================
// CONFIGURED is not VERIFIED. Everything in this block is information typed into this file. Command Center cannot read GitHub
// repository variables or n8n, so it can NOT confirm any of it, and every screen labels it "configured in config.js, not
// verified". A database record (a run heartbeat, the Gate 9 sending switch) is the only thing shown as verified.
//
//   weeklyPull.enabled  false = you have left DISCOVERY_PULL_ENABLED unset in GitHub on purpose.
//                       true  = the weekly pull is switched on (Step 875: set to true in the same change that switched DISCOVERY_PULL_ENABLED on).
//   weeklyPull.setOn    the date you last checked this setting, shown next to it.
export const CONFIGURED_SETTINGS = Object.freeze({
  weeklyPull: Object.freeze({ enabled: true, setOn: '2026-12-10', note: 'DISCOVERY_PULL_ENABLED is set to true: the weekly pull runs on Mondays (Step 875).' })
});

// How long a database read for the Operations view may take before it is reported as unavailable (never blocks the page).
export const OPERATIONS_READ_TIMEOUT_MS = 15 * 1000;

// =====================================================================================================
// Phase 4A: Stark AI (read-only AI copilot)
// =====================================================================================================
// ENABLED (Step 875, Stage E). The Supabase Edge Function "stark-ai" (version 9, reads website research findings) is deployed and
// its secret is configured. The panel is built only for a signed-in administrator (is_admin() must answer exactly true).
// While enabled is false the Command Center makes NO network request for Stark AI and shows no Stark AI "available" state;
// setting it back to false (a revert PR) switches Stark AI off again. PUBLIC VALUES ONLY: no API key belongs here (the Anthropic key
// lives only in Supabase Edge Function secrets, never in this folder).
//
// The limits below mirror the server's limits (the server enforces its own and rejects anything larger).
export const STARK_AI = Object.freeze({
  enabled: true,
  functionName: 'stark-ai',

  requestTimeoutMs: 55 * 1000,        // client gives up after this (the server's own model timeout is shorter)
  pingTimeoutMs: 15 * 1000,
  minSecondsBetweenRequests: 2,       // cooldown after each question
  minSecondsBetweenPings: 10,

  maxMessageChars: 2000,              // one question
  historyMaxEntries: 8,               // 4 question/answer pairs sent with each request
  historyEntryChars: 4000,
  historyTotalChars: 12000,
  storedMessagesMax: 20,              // what is kept in memory for display (memory only, never saved)
  replyMaxChars: 12000
});
