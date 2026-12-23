// Outgoing Email History (one message). READ-ONLY. Shows the complete message exactly as stored, the provider Message-ID,
// the audit history, and the two delivery facts kept apart:
//   1. SMTP submission (what our sender recorded), and
//   2. recipient-server acceptance (NOT recorded anywhere in the database, so it always says so).
// All text reaches the page through textContent only.

import { h, badge, notice, factList, textBlock, fmtDateTime } from '../dom.js';
import { panel, renderDetails } from '../components/ui.js';
import { activityLabel, activityKind, messageTypeLabel } from '../utilities/labels.js';
import { hrefProspect } from '../utilities/query.js';
import { outgoingState, providerIdOf, activitiesForMessage, deliveryEvidence, archiveOf } from '../utilities/outgoing.js';

export const title = 'Outgoing email';

export function crumbs(ctx) {
  return [{ label: 'Activity' }, { label: 'Outgoing Email History', href: '#/outgoing' }, { label: 'Message' }];
}

function backLink() {
  return h('p', {}, h('a', { href: '#/outgoing', text: '← Back to Outgoing Email History' }));
}

function when(value) {
  return value ? fmtDateTime(value) : null;
}

export function render(container, ctx) {
  const snap = ctx.snap;
  const m = (snap.messages || []).find((x) => String(x.id) === String(ctx.param));
  if (!m) {
    container.appendChild(backLink());
    container.appendChild(notice('warn', 'That message was not found. It may have been removed, or the link is wrong.'));
    return;
  }

  const now = new Date();
  const prospect = snap.prospectsById.get(String(m.prospect_id)) || null;
  const providerId = providerIdOf(ctx.providerIds, m.id);
  const state = outgoingState(m, now);
  const audit = activitiesForMessage(snap.activities, m.id);
  const ev = deliveryEvidence(m, providerId, audit);
  const arch = archiveOf(ctx.archive, m);

  container.appendChild(backLink());
  container.appendChild(h('h1', { class: 'cc-h1', text: m.subject || '(no subject)' }));
  container.appendChild(h('div', { class: 'cc-badges' },
    badge(state.label, state.kind),
    badge(messageTypeLabel(m.message_type), 'type'),
    badge('Read-only', 'readonly')
  ));

  const messageIdValue = providerId
    ? h('code', { class: 'cc-mono', text: providerId })
    : (ctx.providerIds && !ctx.providerIds.available
      ? h('span', { class: 'cc-muted', text: 'Could not be read' })
      : h('span', { class: 'cc-muted', text: 'None recorded' }));

  const delivery = panel('Delivery evidence', h('div', {},
    factList([
      ['SMTP submission', h('span', {}, badge(ev.smtp.recorded ? 'Recorded' : 'Not recorded', ev.smtp.recorded ? 'ok' : 'neutral'), ' ' + ev.smtp.headline)],
      ['', h('span', { class: 'cc-muted', text: ev.smtp.detail })],
      ['Provider Message-ID', messageIdValue],
      ['Recipient-server acceptance', h('span', {}, badge('Not recorded', 'warn'), ' ' + ev.recipient.headline)],
      ['', h('span', { class: 'cc-muted', text: ev.recipient.detail })],
      ['Sent-folder copy', h('span', {}, badge(arch.label, arch.kind))],
      ['', h('span', { class: 'cc-muted', text: arch.detail + (arch.reason ? ' ' + arch.reason : '') })]
    ])
  ));

  const record = panel('Message record', factList([
    ['Recipient (prospect\'s current address)', prospect && prospect.contact_email ? prospect.contact_email : null],
    ['Company', prospect
      ? h('a', { href: hrefProspect(prospect.id), text: prospect.company_name || '(unnamed company)' })
      : 'Unknown prospect'],
    ['Message ID', h('code', { class: 'cc-mono', text: String(m.id) })],
    ['Drafted', when(m.created_at)],
    ['Last edited', when(m.edited_at)],
    ['Approved', m.approved ? (when(m.approved_at) || 'Yes') : 'No'],
    ['Approved by', m.approved_by ? h('code', { class: 'cc-mono', text: String(m.approved_by) }) : null],
    ['Send started (claim)', when(m.scheduled_at)],
    ['Sent', when(m.sent_at)],
    ['Rejected', when(m.rejected_at)],
    ['Rejection reason', m.rejection_reason || null]
  ]));

  const draftNote = state.key === 'pending' || state.key === 'other'
    ? 'This text has not been approved yet.'
    : null;
  const text = panel('Message text (exactly as stored)', h('div', {},
    draftNote ? h('p', { class: 'cc-muted', text: draftNote }) : null,
    h('p', { class: 'cc-muted', text: 'Subject' }),
    h('p', { class: 'cc-subject', text: m.subject || '(no subject)' }),
    h('p', { class: 'cc-muted', text: 'Body' }),
    textBlock(m.body, 'cc-textblock-full')
  ));

  const auditBody = audit.length === 0
    ? h('p', { class: 'cc-muted', text: 'No activity records point at this message.' })
    : h('ol', { class: 'cc-timeline' }, audit.map((a) => h('li', {},
      h('div', {}, badge(activityLabel(a.activity_type), activityKind(a.activity_type)), ' ',
        h('span', { class: 'cc-muted', text: fmtDateTime(a.created_at) })),
      renderDetails(a.details)
    )));
  const history = panel('Audit history', h('div', {},
    h('p', { class: 'cc-muted', text: 'Activity records for this message, oldest first. The private approval ledger and send claim are not readable from the browser.' }),
    auditBody
  ));

  container.appendChild(h('div', { class: 'cc-stack' }, delivery, record, text, history));
}
