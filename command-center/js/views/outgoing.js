// Outgoing Email History (list). READ-ONLY: it searches and filters rows that are already loaded in the browser
// (plus the provider Message-IDs loaded by the router with one read-only select). No sending, approving or editing
// happens here, and every database value reaches the page through textContent only.
//
// Desktop: a table. Phone / tablet (<= 960px): each row becomes a card (the same restyling the Activity Feed uses).

import { h, clear, badge, emptyState } from '../dom.js';
import { fmtDate, fmtTime, fmtFull } from '../utilities/format.js';
import { messageTypeLabel } from '../utilities/labels.js';
import { OUTGOING_STATE_ORDER, OUTGOING_STATES, buildOutgoingRows, filterRows, stateCounts, archiveOf } from '../utilities/outgoing.js';

export const title = 'Outgoing Email History';

const LIST_LIMIT = 200;

export function hrefOutgoing(id) {
  return '#/outgoing/' + encodeURIComponent(String(id));
}

function buildRow(r, now, archive) {
  const m = r.message;
  const a = archiveOf(archive, m);
  const recipient = r.prospect && r.prospect.contact_email ? r.prospect.contact_email : 'No address on the prospect record';
  return h('tr', { class: 'cc-arow' },
    h('td', { class: 'cc-acell-type', 'data-label': 'Status' },
      badge(r.state.label, r.state.kind),
      r.state.stuck ? h('div', { class: 'cc-muted', text: 'Older than the stuck-send threshold' }) : null
    ),
    h('td', { class: 'cc-acell-archive', 'data-label': 'Sent folder' },
      a.key === 'none' ? h('span', { class: 'cc-muted', text: '-' }) : badge(a.label, a.kind),
      a.reason ? h('div', { class: 'cc-muted', text: a.reason }) : null
    ),
    h('td', { class: 'cc-acell-when', 'data-label': 'Sent' },
      m.sent_at
        ? h('div', { class: 'cc-when', title: fmtFull(m.sent_at) },
          h('span', { class: 'cc-when-main', text: fmtDate(m.sent_at, now) + ' · ' + fmtTime(m.sent_at) }))
        : h('span', { class: 'cc-muted', text: 'Not sent' })
    ),
    h('td', { class: 'cc-acell-prospect', 'data-label': 'Recipient' },
      h('div', { class: 'cc-subject', text: recipient }),
      h('div', { class: 'cc-muted', text: r.prospect ? (r.prospect.company_name || '(unnamed company)') : 'Unknown prospect' })
    ),
    h('td', { class: 'cc-acell-details', 'data-label': 'Subject' },
      h('a', { class: 'cc-link-strong', href: hrefOutgoing(m.id), text: m.subject || '(no subject)' }),
      h('div', { class: 'cc-muted', text: messageTypeLabel(m.message_type) + (r.providerId ? ' · Message-ID recorded' : '') })
    )
  );
}

function buildTable(rows, now, archive) {
  const shown = rows.slice(0, LIST_LIMIT);
  const wrap = h('div', {});
  wrap.appendChild(h('p', { class: 'cc-muted', text: 'Showing ' + shown.length + ' of ' + rows.length + (rows.length > LIST_LIMIT ? ' (newest first)' : '') }));
  if (shown.length === 0) {
    wrap.appendChild(emptyState('No outgoing emails match.'));
    return wrap;
  }
  const body = h('tbody', {});
  shown.forEach((r) => body.appendChild(buildRow(r, now, archive)));
  wrap.appendChild(h('div', { class: 'cc-table-wrap' },
    h('table', { class: 'cc-table cc-atable cc-otable' },
      h('caption', { class: 'cc-sr-only', text: 'Outgoing emails, newest first' }),
      h('thead', {}, h('tr', {},
        h('th', { scope: 'col', text: 'Status' }),
        h('th', { scope: 'col', text: 'Sent folder' }),
        h('th', { scope: 'col', text: 'Sent' }),
        h('th', { scope: 'col', text: 'Recipient' }),
        h('th', { scope: 'col', text: 'Subject' })
      )),
      body
    )
  ));
  return wrap;
}

export function render(container, ctx) {
  const snap = ctx.snap;
  const now = new Date();
  const rows = buildOutgoingRows(snap, ctx.providerIds, now);
  const counts = stateCounts(rows);

  container.appendChild(h('h1', { class: 'cc-h1', text: 'Outgoing Email History' }));
  container.appendChild(h('p', { class: 'cc-muted', text:
    'Read-only. "Sent" means our sender submitted the message to the outgoing mail server. Whether the recipient\'s server accepted it is ' +
    'not recorded in the database. The recipient shown is the prospect\'s current address.' }));
  if (snap.truncated && snap.truncated.messages) container.appendChild(h('p', { class: 'cc-muted', text: 'Only the newest messages were loaded.' }));
  container.appendChild(h('p', { class: 'cc-muted', text:
    '"Sent folder" is a separate fact: it says whether a copy of the email was saved to the Sent folder of the Stark Tech Studios mailbox after the send was confirmed. ' +
    'A problem with the copy never means the email was not sent.' }));
  if (ctx.archive && !ctx.archive.available) container.appendChild(h('p', { class: 'cc-muted', text: 'The Sent-folder status could not be read, so it is shown as unavailable.' }));
  if (ctx.providerIds && !ctx.providerIds.available) container.appendChild(h('p', { class: 'cc-muted', text: 'Provider Message-IDs could not be read, so they are not shown or searchable.' }));

  const search = h('input', { id: 'cc-outgoing-search', type: 'search', placeholder: 'Recipient, company, subject, Message-ID', autocomplete: 'off', maxlength: '200' });
  const select = h('select', { id: 'cc-outgoing-filter' }, h('option', { value: '', text: 'All statuses (' + rows.length + ')' }));
  OUTGOING_STATE_ORDER.concat(['other']).forEach((key) => {
    if (counts.get(key)) select.appendChild(h('option', { value: key, text: OUTGOING_STATES[key].label + ' (' + counts.get(key) + ')' }));
  });

  container.appendChild(h('div', { class: 'cc-toolbar' },
    h('label', { for: 'cc-outgoing-search', text: 'Search' }), search,
    h('label', { for: 'cc-outgoing-filter', text: 'Status' }), select
  ));

  const results = h('div', {});
  container.appendChild(results);
  const draw = () => {
    clear(results);
    results.appendChild(buildTable(filterRows(rows, select.value, search.value), now, ctx.archive));
  };
  search.addEventListener('input', draw);
  select.addEventListener('change', draw);
  draw();
}
