// Browser-based review (Step 854): pure helpers. No DOM, no network, no database.
//
// What this file is for: the owner opens a discovered business's own website, checks it, and then uses a form in the Command
// Center instead of a Terminal command. These helpers give FAST feedback before a form is sent (the same rules the database
// applies) and turn the database's refusal codes into plain English. They are NOT the security boundary: the database
// functions re-check everything (admin allow-list, duplicates, suppression, do-not-contact, identity, one draft per prospect).
//
// Nothing here approves, schedules or sends anything.

import { leadFinding, briefOf } from './brief.js';

export const FACTS_MIN = 40, FACTS_MAX = 2000;
export const SUBJECT_MIN = 5, SUBJECT_MAX = 200;
export const BODY_MIN = 50, BODY_MAX = 5000;
export const REASON_MAX = 300;

const EMAIL_RE = /^[a-z0-9._%+-]{1,64}@[a-z0-9.-]{3,253}$/;
const HTTPS_RE = /^https:\/\/[a-z0-9]/i;
// Hosts that are the public dataset itself, not independent evidence (the database refuses them too).
const DATASET_HOST_RE = /(^|\.)(overturemaps\.org|amazonaws\.com|blob\.core\.windows\.net|githubusercontent\.com)$/i;
// The same "this looks like an unfilled template" test the database applies to a draft.
const PLACEHOLDER_RE = /\{\{|\}\}|\[\[|\]\]|<%|%>|\$\{|\{[A-Za-z_][A-Za-z0-9_]*\}|__[A-Z_]+__|\b(undefined|NaN)\b|\[object Object\]/;
const PLACEHOLDER_G = new RegExp(PLACEHOLDER_RE.source, 'g');
export const TODO_MARK = '[Write one specific thing';
export const STORED_MARK = 'STORED RECORD (not yet checked by me)';   // starts the optional evidence starting point; it must be replaced by what YOU checked
export const CHECK_MARK = 'REPLACE THIS LINE with what you checked yourself.';   // the suggestion's instruction line; a draft that still contains it is not finished
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;   // newline, carriage return and tab are allowed in a body

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const str = (v) => (v === null || v === undefined ? '' : String(v));

function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

/** Fast feedback for the "verify this business" form. Returns { ok, errors: { field: message }, values } with normalised values. */
export function validateVerification(input) {
  const v = {
    email: str(input && input.email).trim().toLowerCase(),
    sourceUrl: str(input && input.sourceUrl).trim(),
    evidenceUrl: str(input && input.evidenceUrl).trim(),
    facts: str(input && input.facts).trim(),
    attested: !!(input && input.attested)
  };
  const errors = {};
  if (!EMAIL_RE.test(v.email) || v.email.includes('..') || v.email.length > 254) errors.email = 'Enter the business contact address exactly as it is published, for example hello@theirbusiness.com.';
  if (!HTTPS_RE.test(v.sourceUrl) || /\s/.test(v.sourceUrl)) errors.sourceUrl = 'Paste the https:// address of the page where that contact address is published.';
  else if (DATASET_HOST_RE.test(hostOf(v.sourceUrl))) errors.sourceUrl = 'That is the public dataset, not a page of the business. Use the business\'s own page.';
  if (!HTTPS_RE.test(v.evidenceUrl) || /\s/.test(v.evidenceUrl)) errors.evidenceUrl = 'Paste the https:// address of a second, independent page that confirms the business (a county, chamber or listing page).';
  else if (DATASET_HOST_RE.test(hostOf(v.evidenceUrl))) errors.evidenceUrl = 'That is the public dataset, not independent evidence.';
  if (v.facts.length < FACTS_MIN) errors.facts = 'Write what you checked, in your own words (at least ' + FACTS_MIN + ' characters).';
  else if (v.facts.length > FACTS_MAX) errors.facts = 'Keep it under ' + FACTS_MAX + ' characters.';
  else if (CONTROL_RE.test(v.facts)) errors.facts = 'Remove the special characters.';
  else if (v.facts.includes(STORED_MARK) || v.facts.includes(CHECK_MARK)) errors.facts = 'This still has the stored-record starting text. Write what YOU checked, and delete the "' + STORED_MARK + '" and "REPLACE THIS LINE" lines.';
  if (!v.attested) errors.attested = 'Tick the box to confirm you checked this yourself.';
  return { ok: Object.keys(errors).length === 0, errors, values: v };
}

/** Fast feedback for the draft form. */
export function validateDraft(input) {
  const subject = str(input && input.subject).trim();
  const body = str(input && input.body).replace(/\r\n/g, '\n').trim();
  const errors = {};
  if (subject.length < SUBJECT_MIN || subject.length > SUBJECT_MAX) errors.subject = 'The subject needs ' + SUBJECT_MIN + ' to ' + SUBJECT_MAX + ' characters.';
  else if (CONTROL_RE.test(subject) || /\n/.test(subject)) errors.subject = 'The subject must be one plain line.';
  else if (PLACEHOLDER_RE.test(subject)) errors.subject = 'The subject still contains template text (for example {{name}}). Replace it.';
  if (body.length < BODY_MIN || body.length > BODY_MAX) errors.body = 'The message needs ' + BODY_MIN + ' to ' + BODY_MAX + ' characters.';
  else if (CONTROL_RE.test(body)) errors.body = 'Remove the special characters.';
  else if (PLACEHOLDER_RE.test(body)) errors.body = 'The message still contains template text (for example {{name}} or "undefined"). Replace it.';
  else if (body.includes(TODO_MARK)) errors.body = 'Replace the [Write one specific thing ...] line with what you saw on their website.';
  return { ok: Object.keys(errors).length === 0, errors, values: { subject, body } };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The database answers a business refusal as data: { ok:false, result:'refused', reason:'duplicate_contact_email' }.
// These are the plain-English versions. An unknown code is shown as readable words, never hidden.
const REFUSALS = {
  attestation_required: 'Tick the box to confirm you checked the business yourself.',
  invalid_input: 'That request was not valid. Refresh the page and try again.',
  candidate_not_found: 'That business is no longer in the list. Refresh the page.',
  already_in_crm: 'This business is already in the CRM. Open its prospect record instead.',
  candidate_dismissed: 'You marked this business "not a fit". Restore it first if you want to verify it.',
  candidate_not_qualified: 'The rules rejected this business, so it cannot be verified here.',
  crm_status_unchecked: 'The duplicate and suppression check has not run for this business yet.',
  crm_status_possible_duplicate: 'This may duplicate someone already in the CRM (same name and city). Check the Prospects list first. It cannot be verified from this form.',
  crm_status_suppressed: 'This business or its domain is on the suppression list. It cannot be contacted and cannot be verified.',
  overture_release_unknown: 'The discovery run has no directory release recorded, so intake cannot record where this business came from.',
  human_verification_not_attested: 'Tick the box to confirm you checked the business yourself.',
  footer_not_configured: 'The compliance footer has not been verified in the database yet, so no draft can be saved. Nothing was saved.',
  other_footer_present: 'The message already ends with a different footer or contact block. Remove it: the verified footer is added for you. Nothing was saved.',
  footer_text_repeated: 'The footer text already appears inside the message. Remove it: the footer is added for you, once, at the end. Nothing was saved.',
  empty_body: 'The message is empty. Nothing was saved.',
  invalid_company_name: 'The directory name is not usable. Nothing was saved.',
  invalid_website: 'The listed website is not a valid address. Nothing was saved.',
  invalid_website_domain: 'The listed website is not a valid address. Nothing was saved.',
  invalid_city: 'The listed city is not usable. Nothing was saved.',
  invalid_contact_email: 'That contact address does not look right. Use the address exactly as it is published.',
  invalid_contact_email_domain: 'That contact address uses a domain that is not allowed (a test or placeholder domain).',
  contact_source_url_required_or_invalid: 'The page where the contact address is published must be a valid https:// address.',
  evidence_url_required_or_invalid: 'The independent evidence page must be a valid https:// address.',
  source_url_must_not_be_dataset_host: 'One of the pages you gave is the public dataset itself. Use a page of the business or an independent listing.',
  verified_facts_missing_or_invalid: 'Describe what you checked in your own words (40 to 2000 characters, no special characters).',
  verified_by_missing_or_invalid: 'Your account has no usable name. Nothing was saved.',
  invalid_overture_datasets: 'The directory sources for this business are not usable for intake. Nothing was saved.',
  duplicate_website_domain: 'Another prospect already uses this website. Nothing was saved.',
  duplicate_contact_email: 'Another prospect already has this contact address. Nothing was saved.',
  duplicate_conflict_on_insert: 'Another record was created at the same moment. Refresh and look again.',
  overture_id_already_imported: 'This business was already imported.',
  overture_id_already_imported_with_different_website: 'This directory entry was already imported with a different website. Look in Prospects.',
  ambiguous_name_city_match: 'A prospect with the same name in the same city already exists, on a different website. Check the Prospects list; a person must decide. Nothing was saved.',
  suppressed_email: 'That contact address is on the suppression list. It must not be contacted. Nothing was saved.',
  suppressed_domain: 'That address\'s domain is on the suppression list. It must not be contacted. Nothing was saved.',
  check_failed_invalid_email: 'The suppression check could not read that address. Nothing was saved.',
  check_failed_invalid_email_domain: 'The suppression check could not read that address. Nothing was saved.',
  check_failed_invalid_website: 'The suppression check could not read the website. Nothing was saved.',
  subject_and_body_required: 'Write both a subject and a message.',
  research_not_done: 'Website research has not finished for this business, so a draft cannot be made yet.',
  report_changed: 'The report changed after you opened it. Refresh the page and read the current one. Nothing was saved.',
  newer_report_exists: 'A newer version of this report exists. Refresh the page and read that one. Nothing was saved.',
  report_not_found: 'That report is no longer available. Refresh the page.',
  report_not_ready: 'This report has measurements only, so it cannot create a draft.',
  report_does_not_recommend_outreach: 'This report does not recommend outreach, so no draft was made.',
  manual_channel_no_draft: 'This business publishes no e-mail address. A contact form is never submitted for you. No draft was made.',
  report_and_run_hash_required: 'This page does not know which report and research run it is showing. Refresh the page. Nothing was saved.',
  not_in_crm_yet_run_intake_first: 'Verify the business first (that adds it to the CRM), then write the message.',
  identity_not_confirmed: 'The website that was researched could not be confirmed as this business\'s own, so the research cannot be used. Open the real website yourself; no draft was made.',
  research_outdated: 'The research on file was made with an older version of the research tool. It has to be re-run before a draft can use it. No draft was made.',
  no_findings: 'There are no stored findings for this business, so no draft was made.',
  findings_refused: 'The research could not be attached to this prospect. No draft was made.',
  invalid_subject: 'The subject is not acceptable (5 to 200 characters, one line, no template text).',
  invalid_body: 'The message is not acceptable (50 to 5000 characters, no template text such as {{name}} or "undefined").',
  prospect_not_found: 'That prospect no longer exists. Refresh the page.',
  do_not_contact: 'This prospect is marked do-not-contact. No draft was made.',
  already_approved_to_contact: 'This prospect is already approved to contact. No draft was made.',
  ineligible_status: 'This prospect\'s status does not allow a first message. No draft was made.',
  no_human_verified_evidence: 'This prospect has no human-verification record, so no draft was made.',
  already_contacted: 'This prospect has already been contacted. No first message can be made.',
  initial_message_exists: 'A first message already exists for this prospect. Open the Approval Queue.',
  initial_message_exists_conflict_on_insert: 'A first message already exists for this prospect. Open the Approval Queue.',
  unexpected_existing_messages: 'This prospect has other messages already. A person has to look; no draft was made.',
  not_dismissed: 'That business was not marked "not a fit".',
  already_in_crm_or_dismissed: 'That business is already in the CRM or already dismissed.',
  invalid_reason: 'The reason is too long or contains special characters (300 characters maximum).',
  research_run_required: 'This page did not say which research run it was showing. Refresh the page and try again. No draft was made.',
  research_changed: 'The research for this business was re-run after you opened this page. Refresh and read the new findings before writing the message. No draft was made.',
  research_in_progress: 'Research is running for this business right now. Let it finish, then decide.',
  invalid_kind: 'That step is not valid. Refresh the page.',
  date_in_future: 'The date cannot be in the future.',
  date_too_old: 'That date is too far back to be right. Check it.',
  invalid_note: 'The note is too long or contains special characters (300 characters maximum).',
  already_replied: 'This prospect has replied. Handle the reply in the Approval Queue instead; nothing was recorded.',
  no_contact_email: 'This prospect has no contact address recorded. Nothing was recorded.',
  step_out_of_order: 'That step does not follow from where this prospect is now (for example, it was already recorded). Refresh the page. Nothing was recorded.',
  date_before_first_contact: 'That date is before the first contact on record. Check it.',
  date_before_last_contact: 'That date is before the last contact on record. Check it.',
  automated_message_exists_for_this_step: 'An automated message for this step is already approved, scheduled or sent. Nothing was recorded.',
  automated_message_pending: 'An automated message is approved or waiting to send for this prospect. Revoke it first so nothing is sent twice. Nothing was recorded.',
  unapproved_draft_exists_reject_it_first: 'There is an unapproved draft for this step. Reject it in the Approval Queue first, so it can never be sent as a duplicate. Nothing was recorded.',
  status_not_allowed: 'This prospect\'s status does not allow recording a first contact. Nothing was recorded.'
};

export function refusalText(reason) {
  const code = str(reason);
  if (REFUSALS[code]) return REFUSALS[code];
  if (!code) return 'The database refused this request. Nothing was changed.';
  return 'The database refused this request (' + code.replace(/_/g, ' ') + '). Nothing was changed.';
}

/**
 * Turns what a database function returned into one plain outcome the screen can show.
 *   verify / dismiss:  { ok, kind: 'created'|'already_exists'|'refused', reason, message }
 *   draft:             the draft counts only when the draft_result itself says created; findings may be attached even when the draft was refused.
 */
export function outcomeOf(action, data) {
  const d = data && typeof data === 'object' ? data : {};
  if (action === 'draft') {
    const top = str(d.result);
    if (top !== 'created') return { ok: false, kind: 'refused', reason: str(d.reason), message: refusalText(d.reason), findingsAttached: false, stale: ['research_changed', 'research_run_required', 'candidate_not_found', 'report_changed', 'newer_report_exists', 'report_not_found'].indexOf(str(d.reason)) !== -1 };
    const dr = d.draft_result && typeof d.draft_result === 'object' ? d.draft_result : {};
    const attached = !!(d.findings_result && (d.findings_result.result === 'created' || d.findings_result.result === 'already_exists'));
    if (dr.result === 'created') return { ok: true, kind: 'created', reason: 'ok', message: 'The draft was created. It is NOT approved. Review it in the Approval Queue.', findingsAttached: attached, messageId: dr.id || null };
    if (dr.result === 'already_exists') return { ok: true, kind: 'already_exists', reason: str(dr.reason), message: 'A first message already exists for this prospect. Open the Approval Queue.', findingsAttached: attached };
    return { ok: false, kind: 'refused', reason: str(dr.reason), message: (attached ? 'The research was attached to the prospect, but ' : '') + (attached ? refusalText(dr.reason).replace(/^./, (c) => c.toLowerCase()) : refusalText(dr.reason)), findingsAttached: attached };
  }
  const result = str(d.result);
  if (result === 'created' || result === 'already_exists') {
    return { ok: true, kind: result, reason: str(d.reason), message: action === 'verify' ? 'Verified and added to the CRM as "needs review". It is not approved to contact.' : '', id: d.id || null };
  }
  return { ok: false, kind: result || 'refused', reason: str(d.reason), message: refusalText(d.reason) };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// A suggested first message. It is a STARTING POINT that the owner edits; nothing is sent from here and nothing is auto-approved.
// Rules it follows (from the approved outreach decisions): only a confirmed, evidenced observation is mentioned; no price, no
// promised result, no security finding, no invented detail about the business or its owner; the compliance footer is added by the DATABASE when the draft is saved,
// never written here; the greeting is generic because no contact name is stored.
const SIGN_OFF = 'Mike Butcher\nStark Tech Studios';

const clip = (s, n) => { const t = str(s).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : t; };
// text that came from a web page is never allowed to introduce template-looking or control text into a draft
const safe = (s) => {
  let t = str(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ');
  for (let i = 0; i < 5 && PLACEHOLDER_RE.test(t); i++) t = t.replace(PLACEHOLDER_G, ' ');
  if (PLACEHOLDER_RE.test(t)) t = t.replace(/[{}\[\]<>$%_]/g, ' ');   // nothing template-shaped can survive
  return t.replace(/\s+/g, ' ').trim();
};

/**
 * @param c         the discovery candidate row (name, city)
 * @param findings  that candidate's stored findings rows
 * @returns { state: 'ready' | 'no_opportunity', subject, body, basis: { service, observation, source } | null, note }
 */
export function suggestDraft(c, findings) {
  const name = safe(c && c.name).slice(0, 80) || 'your business';
  const city = safe(c && c.city).slice(0, 60);
  const rows = Array.isArray(findings) ? findings : [];
  const subject = 'A quick idea for ' + name;
  const intro = 'Hello,\n\nMy name is Mike Butcher. I run Stark Tech Studios, a small web development business in Chillicothe, Ohio' + (city && city.toLowerCase() !== 'chillicothe' ? ', and I was looking at businesses in ' + city : '') + '.';
  // Same rule as the research engine's cold-outreach pick (see utilities/brief.js): confirmed, small-scope, NOT a security finding. Otherwise: no suggestion.
  const chosen = leadFinding(rows);
  if (!chosen) {
    const b = briefOf(rows);
    return {
      state: 'no_opportunity', subject, basis: null,
      body: intro + '\n\n[Write one specific thing you saw on their website, and one small improvement you would suggest.]\n\nIf that would be useful, I am happy to send a short example, no obligation.\n\n' + SIGN_OFF,
      note: (b.reason || 'No confirmed, small-scope improvement was strong enough.') + ' Nothing is invented for you: write your own observation, or do not write a message.'
    };
  }
  const observation = clip(safe(chosen.observation), 220);
  const solution = clip(safe(chosen.recommended_solution), 240);
  const source = safe(chosen.evidence_source_url);
  const body = intro + '\n\nOne thing I noticed: ' + observation + '\n\nA small improvement could be: ' + solution +
    '\n\nIf that would be useful, I am happy to send a short example of what it could look like, no obligation.\n\n' + SIGN_OFF;
  return { state: 'ready', subject, body, basis: { service: chosen.service, observation, source }, note: 'Built only from the confirmed finding below. Edit it so it sounds like you; remove anything you cannot stand behind.' };
}

/** The contact source recorded by intake in prospects.notes (one "key=value" line each). Used to show WHERE an address was found next to a draft. */
export function contactSourceOf(notes) {
  const out = { sourceUrl: null, verifiedBy: null, verifiedAt: null, release: null };
  const text = str(notes);
  if (!text) return out;
  for (const line of text.split('\n')) {
    const i = line.indexOf('=');
    if (i < 1) continue;
    const key = line.slice(0, i).trim(), val = line.slice(i + 1).trim();
    if (key === 'contact_email_source_url' && /^https:\/\//i.test(val)) out.sourceUrl = val;
    else if (key === 'verified_by') out.verifiedBy = val;
    else if (key === 'verified_at') out.verifiedAt = val;
    else if (key === 'overture_release') out.release = val;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Step 865: the evidence the discovery and research engine ALREADY STORED, laid out for the verification form.
// It prefills only what is stored. The e-mail address itself is never stored by design (the engine keeps only the page it was seen on),
// the independent evidence page is never collected, and nothing here ticks the attestation or writes your "what I checked" text for you.
// Every item is 'stored' (a value exists), 'ambiguous' (needs your eyes) or 'missing' (you must supply it).
const isDatasetUrl = (u) => DATASET_HOST_RE.test(hostOf(u));

export function evidenceOf(c, contact, identity) {
  const cand = c || {};
  const items = [];
  const add = (key, label, state, value, note) => items.push({ key, label, state, value: value || '', note: note || '' });

  add('name', 'Business name (directory)', cand.name ? 'stored' : 'missing', safe(cand.name));
  add('website', 'Website (directory)', cand.website ? 'stored' : 'missing', safe(cand.website));
  const addr = [cand.address, [cand.city, cand.state].filter(Boolean).join(', '), cand.postcode].filter(Boolean).map(safe).join(' · ');
  add('address', 'Address (directory)', addr ? 'stored' : 'missing', addr, addr ? 'As listed in the public directory; check it against an independent page.' : 'No address is stored.');
  const op = str(cand.operating_status).toLowerCase();
  add('operating', 'Operating status (directory)', !op ? 'missing' : (op === 'open' ? 'stored' : 'ambiguous'), safe(cand.operating_status), op && op !== 'open' ? 'The directory does not say it is open. Check that it is still operating.' : (!op ? 'Not recorded: check that it is still operating.' : ''));
  const conf = Number(cand.confidence);
  if (Number.isFinite(conf)) add('confidence', 'Directory confidence', conf >= 0.7 ? 'stored' : 'ambiguous', Math.round(conf * 100) + '%' + (Array.isArray(cand.independent_datasets) ? ' · ' + cand.independent_datasets.length + ' independent directory source(s)' : ''), conf >= 0.7 ? '' : 'Low directory confidence.');

  const id = identity || { state: 'none' };
  const idRaw = cand.research_summary && typeof cand.research_summary === 'object' && cand.research_summary.identity && typeof cand.research_summary.identity === 'object' ? cand.research_summary.identity : null;
  if (id.state === 'confirmed') add('identity', 'Website identity (research engine)', 'stored', 'The pages read matched this business' + (idRaw && idRaw.name_match && idRaw.name_match !== 'none' ? ' (name found in the page ' + safe(idRaw.name_match) + ')' : '') + (idRaw && idRaw.city_seen === true ? ' and the city appears on the site' : '') + '.', 'This is the engine\'s automatic check on the listed website only. It is not independent evidence.');
  else if (id.state === 'untrusted') add('identity', 'Website identity (research engine)', 'ambiguous', id.label || 'Not confirmed', 'The listed website could not be confirmed as this business\'s own. Find their real website yourself.');
  else add('identity', 'Website identity (research engine)', 'missing', '', 'The website identity was not checked.');

  // the contact channel: only the KIND and the PAGE are stored, never the address
  const channels = contact && Array.isArray(contact.channels) ? contact.channels : [];
  const emailPages = Array.from(new Set(channels.filter((x) => x.type === 'email' && x.ownDomain && /^https:\/\//i.test(x.source || '') && !isDatasetUrl(x.source)).map((x) => x.source)));
  const hasEmail = channels.some((x) => x.type === 'email');
  let sourceUrl = '';
  if (contact && contact.blockedByIdentity) add('contact', 'Contact address', 'missing', '', 'The website identity was not confirmed, so no contact page is used. Find the business\'s real site yourself.');
  else if (emailPages.length === 1) { sourceUrl = emailPages[0]; add('contact', 'Contact address', 'stored', 'An address on the business\'s own domain is published at ' + sourceUrl, 'The address itself is not stored by design: open that page, read it, and type it exactly as published.'); }
  else if (emailPages.length > 1) add('contact', 'Contact address', 'ambiguous', emailPages.length + ' pages publish an address: ' + emailPages.slice(0, 3).join(' · '), 'Not filled in: choose the page yourself.');
  else if (hasEmail) add('contact', 'Contact address', 'ambiguous', 'An address was seen, but not on the business\'s own domain (or on a dataset page).', 'Check it by hand; a free-mail or other-domain address needs your judgment.');
  else if (contact && contact.known && channels.some((x) => x.type === 'form')) add('contact', 'Contact address', 'missing', '', 'Only a contact form was found, and intake needs an e-mail address. Look for one yourself, or set the business aside.');
  else add('contact', 'Contact address', 'missing', '', 'No published e-mail address was found on the pages the engine read ("none found" is not "none exists"). Find one yourself, or set the business aside.');

  add('independent', 'Independent evidence page', 'missing', '', 'Not collected by the engine, by design. Find a county, chamber, licence or listing page that confirms the business and paste its address.');

  const stored = items.filter((x) => x.state === 'stored');
  const lines = [STORED_MARK + ' - edit this into what YOU checked:'];
  for (const k of ['name', 'address', 'operating', 'identity']) { const it = items.find((x) => x.key === k); if (it && it.state === 'stored' && it.value) lines.push('- ' + it.label + ': ' + it.value); }
  if (sourceUrl) lines.push('- An address on the business\'s own domain is published at ' + sourceUrl);
  lines.push(CHECK_MARK);
  return { items, prefill: { sourceUrl }, summary: lines.join('\n'), storedCount: stored.length, missing: items.filter((x) => x.state !== 'stored').map((x) => x.label) };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Step 865: recording an e-mail you sent BY HAND (outside the automated sender). It only keeps the CRM truthful so a later automated
// follow-up does not contact the same person twice. It is not a send, not proof of delivery, and creates no message record or message id.
export const MANUAL_STEPS = Object.freeze({
  initial: 'first e-mail',
  followup_1: 'first follow-up',
  followup_2: 'second follow-up'
});

/** Which step can be recorded next for this prospect row (or null when none can). Mirrors the database rules; the database decides. */
export function nextManualStep(p) {
  if (!p || p.do_not_contact === true || p.replied_at || p.status === 'replied' || p.status === 'do_not_contact') return null;
  const count = Number(p.followup_count) || 0;
  if (['researched', 'needs_review', 'approved'].indexOf(p.status) !== -1 && !p.first_contact_at && count === 0) return 'initial';
  if (p.status === 'sent' && count === 0 && p.first_contact_at) return 'followup_1';
  if (p.status === 'followup_1' && count === 1) return 'followup_2';
  return null;
}

/** todayIso = 'YYYY-MM-DD' in the owner's local day (passed in so tests need no clock). */
export function validateManualContact(input, todayIso) {
  const kind = str(input && input.kind), date = str(input && input.date).trim(), note = str(input && input.note).trim();
  const errors = {};
  if (!Object.prototype.hasOwnProperty.call(MANUAL_STEPS, kind)) errors.kind = 'Choose which e-mail this was.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(new Date(date + 'T12:00:00Z').getTime())) errors.date = 'Enter the day you sent it.';
  else if (date > str(todayIso)) errors.date = 'The date cannot be in the future.';
  else if (date < '2025-01-01') errors.date = 'That date is too far back to be right.';
  if (note.length > REASON_MAX) errors.note = 'Keep the note under ' + REASON_MAX + ' characters.';
  else if (CONTROL_RE.test(note)) errors.note = 'Remove the special characters from the note.';
  return { ok: Object.keys(errors).length === 0, errors, values: { kind, date, note } };
}
