// Operations view drawing code (Step 801): the five engine tiles, the data-source line and the Gate 9 sending-status card.
// It only DRAWS what utilities/operations.js produced; it never reads the database and has no buttons that change anything.
// All text goes through h() (textContent only) and every link is an in-page "#/..." route.

import { h, badge, fmtDateTime, fmtRelative } from '../dom.js';
import { BASIS, sendingReasonText } from '../utilities/operations.js';

function when(at, now) {
  return fmtDateTime(at) + ' (' + fmtRelative(at, now) + ')';
}

function engineTile(t, now) {
  const rows = [];
  t.evidence.forEach((e) => {
    rows.push(h('dt', { text: e.label }));
    const value = e.at ? when(e.at, now) + (e.text ? ' · ' + e.text : '') : (e.text || '—');
    rows.push(h('dd', { text: value }));
  });
  return h('article', { class: 'cc-eng cc-eng-' + t.state, 'aria-label': t.label + ': ' + t.stateLabel },
    h('header', { class: 'cc-eng-head' },
      h('h3', { class: 'cc-h3', text: t.label }),
      h('span', { class: 'cc-badges' }, badge(t.stateLabel, t.stateKind))
    ),
    h('p', { class: 'cc-eng-headline', text: t.headline }),
    h('p', { class: 'cc-muted cc-eng-basis', text: t.basisLabel }),
    rows.length ? h('dl', { class: 'cc-facts cc-eng-facts' }, rows) : null,
    t.alerts.map((a) => h('p', { class: 'cc-eng-alert', text: a })),
    t.note ? h('p', { class: 'cc-muted cc-eng-note', text: t.note }) : null,
    t.href ? h('p', { class: 'cc-eng-link' }, h('a', { href: t.href, text: t.linkLabel || 'Open' })) : null
  );
}

/** The five tiles. `ops` is the object from buildOperations(). */
export function engineStrip(ops, now) {
  return h('div', { class: 'cc-eng-grid' }, ops.tiles.map((t) => engineTile(t, now)));
}

/** One line saying which reads worked, so a missing piece is visible rather than silent. */
export function dataSourcesLine(ops, now) {
  const parts = ops.sources.map((s) => s.label + ': ' + (s.ok ? 'read' : 'not available'));
  const failed = ops.sources.filter((s) => !s.ok);
  return h('div', { class: 'cc-eng-sources' },
    h('p', { class: 'cc-muted', text: 'Read at ' + fmtDateTime(ops.generatedAt) + '. ' + parts.join(' · ') + '.' }),
    failed.map((s) => h('p', { class: 'cc-muted', text: s.label + ': ' + s.detail }))
  );
}

/** System Status: the Gate 9 sending status in full. Read-only: there are no buttons. */
export function sendingStatusCard(send, now) {
  if (!send || !send.available) {
    return h('article', { class: 'cc-hcard cc-hcard-info' },
      h('header', { class: 'cc-hcard-head' }, h('h3', { class: 'cc-h3', text: 'Sending status' }), h('span', { class: 'cc-badges' }, badge('Unavailable', 'warn'))),
      h('p', { class: 'cc-muted cc-hcard-line', text: 'The sending status could not be read. ' + sendingReasonText(send && send.reason) + ' Nothing is assumed about whether sending is on.' }));
  }
  const num = (v) => (v === null || v === undefined ? 'unreadable' : String(v));
  const sw = send.sending === 'on' ? ['Switched on', 'info'] : send.sending === 'off' ? ['Switched off', 'neutral'] : ['Unrecognised', 'warn'];
  const rows = [
    ['Sending switch', send.sending === 'unknown' ? 'The database returned a value this screen does not recognise' : send.sending],
    ['Daily send cap', num(send.dailyCap)],
    ['Approved, waiting to send', num(send.approvedWaiting)],
    ['Scheduled', num(send.scheduled)],
    ['Authorized, in flight', num(send.authorizedInFlight)],
    ['Authorized over 30 min, no result', num(send.staleAuthorized)],
    ['Read from the database', when(send.readAt, now)]
  ];
  const stale = send.staleAuthorized > 0;
  return h('article', { class: 'cc-hcard cc-hcard-' + (stale ? 'exception' : 'info') },
    h('header', { class: 'cc-hcard-head' }, h('h3', { class: 'cc-h3', text: 'Sending status' }), h('span', { class: 'cc-badges' }, badge(sw[0], sw[1]))),
    h('p', { class: 'cc-muted cc-hcard-line', text: BASIS.database + ' (Gate 9 status function, read-only). This is the database switch, not proof that the n8n sender is running.' }),
    h('dl', { class: 'cc-facts' }, rows.flatMap((r) => [h('dt', { text: r[0] }), h('dd', { text: r[1] })])),
    stale ? h('p', { class: 'cc-hcard-exception', text: send.staleAuthorized + ' send(s) were authorized over 30 minutes ago with no result recorded. Check the Sent folder first and do not resend.' }) : null,
    h('p', { class: 'cc-muted cc-hcard-line', text: 'To change the switch, the cap or a stuck send, use your Terminal operator steps. This page cannot change them.' })
  );
}
