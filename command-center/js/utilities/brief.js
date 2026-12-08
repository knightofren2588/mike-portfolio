// The internal sales brief for ONE researched business (Step 865): pure helpers. No DOM, no network, no database, no model call.
//
// What it does: takes the findings the research engine already stored and lays them out the way you decide with them:
//   what was CONFIRMED (seen directly), what is only POTENTIAL (an inference to check by hand), what is UNKNOWN (not measured),
//   which single small improvement a cold email may lead with, the service and deliverables that follow from it, and an INTERNAL
//   price guidance range. Nothing here is written by a model and nothing is invented: every sentence comes from the stored finding
//   text or from the fixed tables below.
//
// Rules (each is asserted by a test, and the tables are compared with the backend source when it is present):
//   * The lead finding follows the engine's own cold-outreach rule (research/lib/opportunity.mjs pickOutreachOpportunity): confirmed,
//     NOT a security finding, SMALL scope, score >= 25. A larger project or a "potential" finding never leads a first email.
//   * With no lead finding the answer is "hold": no email is suggested. You may dismiss the business, wait for more research, or
//     write your own message from what you saw yourself.
//   * The price range is INTERNAL guidance for you. It is never put in a message, never a quote, and you decide every price.
//   * Finding text is data from a stranger's website. It is shown as text and never treated as an instruction.

import { latestRun } from './findings.js';

export const MIN_SCORE = 25;   // = MIN_SCORE in research/lib/opportunity.mjs

/** = EFFORT.small in research/lib/opportunity.mjs: the checks that are a cheap, well-bounded fix. Everything else is a larger project. */
export const SMALL_CHECKS = Object.freeze(['viewport_missing', 'phone_not_clickable', 'copyright_year_old', 'title_missing', 'meta_description_missing', 'h1_missing', 'local_schema_missing',
  'html_lang_missing', 'images_missing_alt', 'zoom_disabled', 'form_fields_unlabeled', 'no_contact_form', 'no_analytics', 'noindex_directive', 'render_blocking_scripts',
  'https_not_used', 'security_headers_missing', 'server_version_disclosed']);

const STATUS_FACTOR = { confirmed: 1, potential: 0.6, unknown: 0 };
const CONF_FACTOR = { high: 1, medium: 0.75, low: 0.5 };
export const HOURLY = 75;

/**
 * Internal price guidance. SOURCE OF THE NUMBERS:
 *   small            the director's guidance (Step 865): $75/hour baseline, affordable $150-$500 small-business improvements
 *   everything else  "Internal pricing guidance (Mike's working ranges, NOT quotes)" in stark-tech-backend/supabase/functions/stark-ai/prompt.ts
 * `high: null` means "and up". Where no range is listed the text says so: the price then needs your judgment.
 */
export const PRICING = Object.freeze({
  small: Object.freeze({ low: 150, high: 500, label: 'Small improvement' }),
  audit: Object.freeze({ low: 250, high: 750, label: 'Website / technology audit' }),
  diagnostic: Object.freeze({ low: 250, high: 450, label: 'Diagnostic' }),
  ai_response: Object.freeze({ low: 1250, high: 3000, label: 'AI lead and customer response system' }),
  custom_app: Object.freeze({ low: 2500, high: null, label: 'Custom application' }),
  security: Object.freeze({ low: 500, high: 1500, label: 'Cybersecurity review' })
});

const money = (n) => '$' + Number(n).toLocaleString('en-US');
export function rangeText(p) {
  if (!p) return 'No working range is listed for this: the price needs your judgment.';
  return p.high === null ? money(p.low) + '+' : money(p.low) + '–' + money(p.high);
}
const hours = (p) => (p && p.high !== null ? Math.round(p.low / HOURLY) + '–' + Math.round(p.high / HOURLY) + ' hours at $' + HOURLY + '/hour' : null);

const SERVICE_PRICE = {
  'AI chatbots & automation': 'ai_response',
  'Custom web applications': 'custom_app',
  'Website modernization': 'audit',
  'Web design & development': 'audit',
  'Consulting': 'audit',
  'Cybersecurity assessment': 'security'
};

export const scoreOf = (f) => Math.round((Number(f && f.weight) || 0) * (STATUS_FACTOR[f && f.status] || 0) * (CONF_FACTOR[f && f.confidence] || 0) * 10) / 10;
export const isSecurity = (f) => !!f && (f.category === 'security' || f.service === 'Cybersecurity assessment');
export const isSmall = (f) => !!f && SMALL_CHECKS.indexOf(f.check_id) !== -1;
const byScore = (a, b) => scoreOf(b) - scoreOf(a) || (String(a.check_id) < String(b.check_id) ? -1 : 1);
const text = (v, n) => String(v === null || v === undefined ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

/** The finding a first email may lead with, or null. Same rule as the research engine's pickOutreachOpportunity. */
export function leadFinding(rows) {
  const list = (Array.isArray(rows) ? rows : []).filter((f) => f && f.status === 'confirmed' && !isSecurity(f) && isSmall(f) && scoreOf(f) >= MIN_SCORE).sort(byScore);
  return list[0] || null;
}

/**
 * The brief. `rows` = the stored findings of THE research run on screen (pass only that run; this function does not pick one).
 * Returns { state: 'ready' | 'hold' | 'no_research', ... } with everything as plain text, ready to show.
 */
export function briefOf(rows) {
  const run = Array.isArray(rows) ? rows.filter((f) => f && typeof f === 'object') : [];
  if (run.length === 0) return { state: 'no_research', reason: 'No research is stored for this business yet. Nothing can be recommended.' };

  const confirmed = run.filter((f) => f.status === 'confirmed').sort(byScore);
  const potential = run.filter((f) => f.status === 'potential').sort(byScore);
  const unknown = run.filter((f) => f.status === 'unknown');
  const heldBack = run.filter((f) => f.status !== 'unknown' && isSecurity(f)).length;
  const show = (f) => ({ check_id: f.check_id, title: text(f.title, 120), observation: text(f.observation, 300), source: /^https:\/\//i.test(f.evidence_source_url || '') ? text(f.evidence_source_url, 300) : '', service: text(f.service, 60), scope: isSmall(f) ? 'small' : 'larger', security: isSecurity(f) });
  const larger = confirmed.filter((f) => !isSecurity(f) && !isSmall(f) && scoreOf(f) >= MIN_SCORE).slice(0, 3).map((f) => ({ ...show(f), range: rangeText(PRICING[SERVICE_PRICE[f.service]] || null), rangeLabel: (PRICING[SERVICE_PRICE[f.service]] || {}).label || 'Needs your judgment' }));

  const base = {
    confirmed: confirmed.map(show), potential: potential.map(show), unknown: unknown.map((f) => ({ check_id: f.check_id, title: text(f.title, 120), observation: text(f.observation, 200) })),
    heldBackSecurity: heldBack, largerProjects: larger
  };

  const lead = leadFinding(run);
  if (!lead) {
    return {
      state: 'hold', ...base,
      reason: 'No confirmed, small-scope improvement reached the minimum score, so no first email is suggested. ' +
        (larger.length ? 'There ' + (larger.length === 1 ? 'is a larger project' : 'are larger projects') + ' on the record (below), but a larger project does not lead a cold email. ' : '') +
        (potential.length ? 'Potential findings need checking by hand first. ' : '') +
        'Options: set the business aside ("Not a fit", reversible), wait for more research, or write your own message from what you saw yourself.'
    };
  }
  // the same small, confirmed, non-security findings can be one tidy bundle (lead first, at most two more from other categories)
  const bundle = [lead].concat(run.filter((f) => f !== lead && f.status === 'confirmed' && !isSecurity(f) && isSmall(f) && scoreOf(f) >= MIN_SCORE && f.category !== lead.category).sort(byScore).slice(0, 2));
  const p = PRICING.small;
  return {
    state: 'ready', ...base,
    lead: show(lead),
    service: text(lead.service, 60),
    deliverables: bundle.map((f) => text(f.recommended_solution, 240)).filter(Boolean).concat(['A short written note of what was changed, and a check on a phone and a computer.']),
    price: { text: rangeText(p), label: p.label, hours: hours(p), internalOnly: true },
    reasoning: [
      'The strongest confirmed, small-scope, non-security finding is "' + text(lead.title, 120) + '" (score ' + scoreOf(lead) + ', ' + text(lead.confidence, 12) + ' confidence), seen at ' + (text(lead.evidence_source_url, 200) || 'a page the research read') + '.',
      'It is a small, well-bounded fix, so it fits the ' + rangeText(p) + ' band (about ' + hours(p) + '). Bundling ' + (bundle.length > 1 ? 'the other confirmed small fixes listed' : 'nothing else') + ' changes the scope, not the baseline.',
      'The impact stated in the research is qualitative only: ' + (text(lead.impact_note, 240) || 'none recorded') + ' No result, percentage or dollar figure is promised.'
    ],
    reminder: 'The price is for your planning only. It is not in the suggested message and is never a quote: you decide every price.'
  };
}
