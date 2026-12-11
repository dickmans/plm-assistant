// daily-digest utility: one mail per user with their My Outstanding Work, split into
//   a) new tasks (state set in the past 24 hours),  b) still pending tasks,  c) follow-ups on tasks that left the list.
//  - Reads every active user's list through impersonation (X-user-id). Reads only: nothing is written to the tenant.
//  - New tasks with a due date (milestoneDate) get an .ics calendar file attached.
//  - Mails are written to work/digest/<date>/<user>/ as .html, .eml and .ics. With dryRun:false they are also sent by SMTP (lib/mailer.js, config/mail.json).
//  - State per user in .data/digest/<tenant>/<mail>/: one snapshot per day (the list as it was) and followups.json
//    (tasks that left the list, kept for 7 days).
const fs   = require('fs');
const path = require('path');
const plm  = require('./plm');
const config = require('./config');
const mailer = require('./mailer');

const DATA_DIR = path.join(__dirname, '..', '.data', 'digest');   // state lives in <DATA_DIR>/<tenant>/<user mail>/, so tenants never share snapshots or follow-ups
const OUT_DIR  = path.join(__dirname, '..', 'work', 'digest');
const HOUR = 3600000, DAY = 86400000;
const KEEP_DAYS = 7;

const lc = (s) => String(s || '').trim().toLowerCase();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dayKey = (d) => { const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
const safeName = (s) => String(s).replace(/[^a-zA-Z0-9._@-]+/g, '_');
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

async function pool(items, size, fn) {
    const out = new Array(items.length); let next = 0;
    await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
        while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
    }));
    return out;
}

// "a@x.com, b@x.com" | ['a@x.com'] | undefined -> Set of lower case mail addresses (or null when empty)
function mailSet(v) {
    const list = Array.isArray(v) ? v : String(v || '').split(/[\s,;]+/);
    const s = new Set(list.map(lc).filter(Boolean));
    return s.size ? s : null;
}
// include (when given) restricts to those users, exclude removes users; matched on mail address only
const allowed = (mail, include, exclude) => (!include || include.has(lc(mail))) && !(exclude && exclude.has(lc(mail)));

// Workspaces: names or numeric ids, case-insensitive. Names can contain spaces, so a string is split on commas and semicolons only.
function workspaceSet(v) {
    const list = Array.isArray(v) ? v : String(v || '').split(/[,;]+/);
    const s = new Set(list.map(lc).filter(Boolean));
    return s.size ? s : null;
}
const wsKeys = (e) => [String(e.wsId), lc(e.workspace)];
const wsAllowed = (e, include, exclude) => (!include || wsKeys(e).some((k) => include.has(k))) && !(exclude && wsKeys(e).some((k) => exclude.has(k)));

const itemUrl = (tenant, wsId, id) =>
    `https://${tenant}.autodeskplm360.net/plm/workspaces/${wsId}/items/itemDetails?view=full&tab=details&mode=view&itemId=urn%60adsk%2Cplm%60tenant%2Cworkspace%2Citem%60${String(tenant).toUpperCase()}%2C${wsId}%2C${id}`;

/* ---------- reading ---------- */

// Active users with their mail address. Users whose detail cannot be read or that have no mail are returned in `skipped`.
async function listUsers() {
    const refs = await plm.listAll('/api/v3/users?mappedOnly=false&activeOnly=true', 'users');
    const users = [], skipped = [];
    await pool(refs, 4, async (u) => {
        const id = plm.idOf(u.link);
        try {
            const d = await plm.get(`/api/v3/users/${encodeURIComponent(id)}`);
            if (!d.email) skipped.push({ user: id, reason: 'no mail address' });
            else users.push({ id, mail: d.email, name: d.displayName || u.title || d.email });
        } catch (e) { skipped.push({ user: id, reason: `user detail not readable (${e.status || e.message.slice(0, 60)})` }); }
    });
    return { users: users.sort((a, b) => a.mail.localeCompare(b.mail)), skipped };
}

// Every read of the list makes Fusion Manage start a recalculation and returns the last finished result ("recalculating" is
// therefore almost always true). So: read once to trigger it, then re-read until lastRecalculateUpdate is newer than that start.
async function fetchOutstanding(user, { waitMs = 4000, retries = 4 } = {}) {
    const read = () => plm.runAs(user.mail, () => plm.get('/api/v3/users/@me/outstanding-work'));
    let r = (await read()) || {};                                                              // some users get an empty answer: treat as no work
    const startedAt = Date.parse(r.lastRecalculateStarted || '') || 0;
    let fresh = Date.parse(r.lastRecalculateUpdate || '') >= startedAt;
    for (let i = 0; !fresh && i < retries; i++) {
        await sleep(waitMs);
        r = (await read()) || {};
        fresh = Date.parse(r.lastRecalculateUpdate || '') >= startedAt;
    }
    return { rows: r.outstandingWork || [], count: r.count, fresh };
}

function normalize(row, tenant) {
    const wsId = plm.idOf(row.workspace?.link), itemId = plm.idOf(row.item?.link);
    return {
        key: `${wsId}/${itemId}`, wsId, itemId,
        title: row.item?.title || `Item ${itemId}`, workspace: row.workspace?.title || `Workspace ${wsId}`,
        state: row.workflowStateName || row.item?.currentState || '', stateSetDate: row.workflowStateSetDate || null,
        due: row.milestoneDate ? String(row.milestoneDate).slice(0, 10) : null, milestoneStatus: row.milestoneStatus || null,
        escalated: Boolean(row.escalated), delegated: Boolean(row.delegated),
        url: itemUrl(tenant, wsId, itemId)
    };
}

// New = state set within the last 24 hours. Dates carry a time zone offset, so they are compared as instants.
function split(entries, now) {
    const since = now.getTime() - DAY;
    const isNew = (e) => e.stateSetDate && Date.parse(e.stateSetDate) >= since;
    const today = dayKey(now);
    // order (every section): tasks with a due date first, earliest due date first (so overdue tasks come first); then tasks without due date, latest 'in state since' first
    const since_ = (e) => Date.parse(e.stateSetDate || '') || 0;
    const byDue = (a, b) => (!a.due - !b.due) || (a.due ? a.due.localeCompare(b.due) || since_(b) - since_(a) : since_(b) - since_(a)) || a.title.localeCompare(b.title);
    return {
        newItems: entries.filter(isNew).sort(byDue),
        pending : entries.filter((e) => !isNew(e)).sort(byDue)
    };
}
// last day (Sunday) of the calendar week that contains the given day (YYYY-MM-DD); "this week" = today up to and including that Sunday
function weekEnd(day) {
    const d = new Date(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10));
    d.setDate(d.getDate() + ((7 - d.getDay()) % 7));
    return dayKey(d);
}
const isOverdue = (e, today) => Boolean(e.due && e.due < today);

/* ---------- state (snapshots and follow-ups) ---------- */

const tenantDataDir = (tenant) => path.join(DATA_DIR, safeName(String(tenant)));
const userDir = (dataDir, mail) => path.join(dataDir, safeName(lc(mail)));
const readJson = (f, fallback) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fallback; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2) + '\n'); };

// Latest snapshot from an EARLIER day than today (yesterday normally; older when the job did not run).
function previousSnapshot(dir, today) {
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f) && f.slice(0, 10) < today).sort(); } catch { /* none yet */ }
    return files.length ? readJson(path.join(dir, files.at(-1)), null) : null;
}
function pruneSnapshots(dir, today) {
    const limit = dayKey(new Date(Date.parse(today + 'T12:00:00') - (KEEP_DAYS + 1) * DAY));
    try { for (const f of fs.readdirSync(dir)) if (/^\d{4}-\d{2}-\d{2}\.json$/.test(f) && f.slice(0, 10) < limit) fs.unlinkSync(path.join(dir, f)); } catch { /* none */ }
}

/* ---------- follow-ups ---------- */

// What happened to a task that left the user's list: current state, responsible user(s), last workflow action since it reached the user.
async function followUp(entry, recipientMail) {
    const base = `/api/v3/workspaces/${entry.wsId}/items/${entry.itemId}`;
    const out = { ...entry, currentState: null, responsible: [], action: null, note: null };
    try {
        const item = await plm.get(base);
        out.currentState = item.currentState?.title || null;
        if (item.deleted) { out.note = 'Item was deleted'; return out; }
    } catch (e) {
        out.note = e.status === 404 ? 'Item no longer exists' : `Item not readable (${e.status || 'error'})`;
        return out;
    }
    try {
        const o = await plm.get(`${base}/owners`);
        out.responsible = (o?.owners || []).map((x) => ({ name: x.shortDesc, mail: x.longDesc, type: x.ownerType }));
    } catch { /* owners are optional information */ }
    try {
        const res = await plm.get(`${base}/logs?offset=0&limit=20`);                           // null (204) when there is no history
        const since = Date.parse(entry.stateSetDate || '') || 0;
        const hit = (res?.items || []).find((l) => l.action?.shortName === 'Workflow Action' && Date.parse(l.timeStamp) >= since);
        if (hit) {
            const by = hit.user?.email || '';
            out.action = {
                name: String(hit.description || '').replace(/^Workflow action:\s*/i, '') || 'Workflow action',
                by: hit.user?.title || by, byMail: by, at: hit.timeStamp, byOther: lc(by) !== lc(recipientMail)
            };
        }
    } catch { /* history is optional information */ }
    return out;
}

/* ---------- calendar ---------- */

const icsText = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
function fold(line) {                                                                     // RFC 5545: max 75 octets per line
    const out = []; let cur = '';
    for (const ch of line) {
        if (Buffer.byteLength(cur + ch) > (out.length ? 74 : 75)) { out.push(cur); cur = ch; } else cur += ch;
    }
    out.push(cur);
    return out.join('\r\n ');
}
// All-day event on the due date. The UID is stable per task, so a re-sent invitation updates the event instead of duplicating it.
function buildIcs(entry, tenant, now) {
    const d = entry.due.replace(/-/g, '');
    const next = new Date(Date.UTC(+entry.due.slice(0, 4), +entry.due.slice(5, 7) - 1, +entry.due.slice(8, 10)) + DAY).toISOString().slice(0, 10).replace(/-/g, '');
    const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
    const lines = [
        'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//plm-assistant//daily digest//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
        'BEGIN:VEVENT', `UID:${tenant}-${entry.wsId}-${entry.itemId}@plm-assistant`, `DTSTAMP:${stamp}`,
        `DTSTART;VALUE=DATE:${d}`, `DTEND;VALUE=DATE:${next}`,
        `SUMMARY:${icsText(`Due: ${entry.title}`)}`,
        `DESCRIPTION:${icsText(`${entry.workspace}, state ${entry.state}\nOpen the task: ${entry.url}`)}`,
        `URL:${entry.url}`, 'TRANSP:TRANSPARENT', 'STATUS:CONFIRMED', 'END:VEVENT', 'END:VCALENDAR'
    ];
    return lines.map(fold).join('\r\n') + '\r\n';
}

/* ---------- mail ---------- */

// Autodesk brand (brand.autodesk.com): Black / White / Hello Yellow lead, Warm Slate and Slate for hierarchy, Arial because
// email clients cannot embed Artifakt. Hello Yellow only sits on Black (never next to White). Dusk is the single functional
// tertiary (overdue) and carries Black text, because White on Dusk fails contrast.
const C = { black: '#000000', white: '#FFFFFF', yellow: '#FFFF00', warm: '#D5D5CB', warm100: '#F5F5F0', slate: '#666666', dusk: '#F2520A' };
const FONT = 'Arial,Helvetica,sans-serif';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const FULL_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const shortDate = (iso) => (iso ? `${+String(iso).slice(8, 10)} ${MONTHS[+String(iso).slice(5, 7) - 1]} ${String(iso).slice(0, 4)}` : '');
const landingUrl = (tenant) => `https://${tenant}.autodeskplm360.net/`;                              // Fusion Manage landing page of the tenant
const SUBJECT = 'Your Daily PLM Task Report';                                                      // always the same
// "Dec 2nd, 2026"
const ordinalDate = (day) => { const d = +day.slice(8, 10), sfx = d % 100 >= 11 && d % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[d % 10] || 'th'); return `${MONTHS[+day.slice(5, 7) - 1]} ${d}${sfx}, ${day.slice(0, 4)}`; };
const longDate = (day) => `${+day.slice(8, 10)} ${FULL_MONTHS[+day.slice(5, 7) - 1]} ${day.slice(0, 4)}`;
const when = (iso) => { try { return shortDate(new Date(iso).toISOString()); } catch { return ''; } };

const TH = `style="text-align:left;padding:12px;background:${C.warm100};border-bottom:1px solid ${C.warm};font:bold 12px ${FONT};color:${C.black}"`;
const TD = `style="padding:12px;border-bottom:1px solid ${C.warm};font:14px/20px ${FONT};color:${C.black};vertical-align:top"`;
const TDN = TD.replace('vertical-align:top', 'vertical-align:top;white-space:nowrap');                 // dates and states stay on one line
// Urgent process types: their rows get a pale yellow background (derived from the brand Yellow), a black marker bar and a "Priority" label
const PRIORITY_WORKSPACES = new Set(['change requests', 'change orders', 'problem reports', 'change tasks', 'lean change orders']);
const isPriority = (e) => PRIORITY_WORKSPACES.has(String(e.workspace || '').trim().toLowerCase());
const HI = '#FFFBCC';
const rowCells = (e, cells) => { const p = isPriority(e); return cells.map((c, i) => c.replace('style="', `style="${p ? `background:${HI};` : ''}${i === 0 ? `border-left:4px solid ${p ? C.black : 'transparent'};` : ''}`)).join(''); };
const TDT = TD.replace('vertical-align:top', 'vertical-align:top;white-space:nowrap;overflow:hidden;text-overflow:ellipsis');   // task cell: never wraps (clipped with an ellipsis if even the wide column is too narrow)
// Fixed column widths (px, sum = 1036 = mail width 1100 minus 2 x 32 padding) shared by all tables, so columns line up across the sections
const COLS_TASK = [480, 120, 150, 286], COLS_FOLLOW = [480, 120, 150, 120, 166];
const tableOpen = (cols) => `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;table-layout:fixed"><colgroup>${cols.map((w) => `<col width="${w}" style="width:${w}px">`).join('')}</colgroup>`;
const SUB = `font:12px/16px ${FONT};color:${C.slate}`;

const tag = (text) => `<span style="display:inline-block;padding:2px 8px;border-radius:4px;background:${C.dusk};color:${C.black};font:bold 12px/16px ${FONT}">${text}</span>`;
function dueCell(e, today) {
    if (!e.due) return `<span style="${SUB}">No due date</span>`;
    return e.due < today ? `${esc(shortDate(e.due))}<br>${tag('Overdue')}` : esc(shortDate(e.due));
}
const flags = (e) => [e.escalated ? 'escalated' : '', e.delegated ? 'delegated' : ''].filter(Boolean).join(', ');
const taskCell = (e) => `<a href="${esc(e.url)}" title="${esc(e.title)}" style="white-space:nowrap;color:${C.black};font-weight:bold;text-decoration:underline">${esc(e.title)}</a><br><span style="${SUB}">${isPriority(e) ? `<strong style="color:${C.black}">Priority: ${esc(e.workspace)}</strong>` : esc(e.workspace)}${flags(e) ? `, ${flags(e)}` : ''}</span>`;
const none = (text) => `<p style="margin:0;font:14px/20px ${FONT};color:${C.slate}">${text}</p>`;

function taskTable(rows, today, empty = 'Nothing here.') {
    if (!rows.length) return none(empty);
    return tableOpen(COLS_TASK) + `<tr><th ${TH}>Task</th><th ${TH}>State</th><th ${TH}>Due</th><th ${TH}>In state since</th></tr>` +
        rows.map((e) => `<tr>${rowCells(e, [`<td ${TDT}>${taskCell(e)}</td>`, `<td ${TDN}>${esc(e.state)}</td>`, `<td ${TDN}>${dueCell(e, today)}</td>`, `<td ${TDN}>${esc(shortDate(e.stateSetDate))}</td>`])}</tr>`).join('') + '</table>';
}
function followTable(rows) {
    if (!rows.length) return none('No tasks have left your list in the past week.');
    const who = (r) => r.responsible.length ? r.responsible.map((x) => esc(x.name || x.mail)).join(', ') : '–';
    const act = (r) => {
        if (r.note) return esc(r.note);
        if (!r.action) return `<span style="${SUB}">No action yet</span>`;
        return `<strong>${esc(r.action.name)}</strong><br><span style="${SUB}">by ${r.action.byOther ? esc(r.action.by) : 'you'}, ${esc(when(r.action.at))}</span>`;
    };
    return tableOpen(COLS_FOLLOW) + `<tr><th ${TH}>Task</th><th ${TH}>Left your list</th><th ${TH}>Now in state</th><th ${TH}>Responsible now</th><th ${TH}>Action taken since</th></tr>` +
        rows.map((r) => `<tr>${rowCells(r, [`<td ${TDT}>${taskCell(r)}</td>`, `<td ${TDN}>${esc(shortDate(r.removedOn))}</td>`, `<td ${TDN}>${esc(r.currentState || '–')}</td>`, `<td ${TD}>${who(r)}</td>`, `<td ${TD}>${act(r)}</td>`])}</tr>`).join('') + '</table>';
}

const stat = (n, label, last) => `<td width="20%" valign="top" style="padding:0 12px 0 ${last === 0 ? 0 : 12}px;${last === 4 ? '' : `border-right:1px solid ${C.slate};`}"><div style="font:bold 36px/40px ${FONT};color:${C.yellow}">${n}</div><div style="font:14px/20px ${FONT};color:${C.warm}">${label}</div></td>`;
const section = (title, count, body, note = '') => `<tr><td style="padding:64px 32px 0 32px"><h2 style="margin:0 0 4px 0;font:bold 20px/28px ${FONT};color:${C.black}">${title} <span style="font-weight:normal;color:${C.slate}">${count}</span></h2>${note ? `<p style="margin:0 0 12px 0;${SUB}">${note}</p>` : '<div style="height:12px"></div>'}${body}</td></tr>`;

function buildMail({ user, tenant, now, newItems, pending, followups, calendar, warnings }) {
    const today = dayKey(now), end = weekEnd(today);
    const overdueCount = [...newItems, ...pending].filter((e) => isOverdue(e, today)).length;
    const priorityCount = [...newItems, ...pending].filter(isPriority).length;   // CR, PR, CO, CT and LCO tasks (new and pending)
    const dueWeek = pending.filter((e) => e.due && e.due >= today && e.due <= end);   // still pending only, overdue tasks are not "due this week"
    const subject = SUBJECT;
    const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:${C.warm100}">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:${C.warm100}"><tr><td align="center" style="padding:24px 8px">
<table role="presentation" width="1100" cellspacing="0" cellpadding="0" style="width:100%;max-width:1100px;background:${C.white};font-family:${FONT}">
<tr><td style="background:${C.black};padding:32px">
  <h1 style="margin:0 0 4px 0;font:bold 28px/36px ${FONT};color:${C.white}">Your Daily PLM Task Report</h1>
  <p style="margin:0 0 24px 0;font:14px/20px ${FONT};color:${C.warm}">${esc(user.name)}, ${esc(longDate(today))} &nbsp;|&nbsp; <a href="${esc(landingUrl(tenant))}" style="color:${C.white};font-weight:bold;text-decoration:underline">Find your latest outstanding work list in PLM</a></p>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>${stat(newItems.length, 'New in 24 hours', 0)}${stat(pending.length, 'Still pending', 1)}${stat(overdueCount, 'Overdue', 2)}${stat(priorityCount, 'Urgent processes', 3)}${stat(followups.length, 'Follow-ups', 4)}</tr></table>
</td></tr>
${warnings.map((w) => `<tr><td style="padding:16px 32px 0 32px"><p style="margin:0;padding:12px 16px;border-left:4px solid ${C.dusk};background:${C.warm100};font:14px/20px ${FONT};color:${C.black}">${esc(w)}</p></td></tr>`).join('')}
${[...newItems, ...pending, ...followups].some(isPriority) ? `<tr><td style="padding:24px 32px 0 32px"><p style="margin:0;padding:12px 16px;border-left:4px solid ${C.black};background:${HI};font:14px/20px ${FONT};color:${C.black}"><strong>Highlighted rows are more urgent:</strong> Change Requests, Change Orders, Lean Change Orders, Change Tasks and Problem Reports.</p></td></tr>` : ''}
${section('New in the past 24 hours', newItems.length, taskTable(newItems, today), calendar.length ? `${calendar.length} calendar file${calendar.length === 1 ? ' is' : 's are'} attached, so you can add the due dates to your calendar.` : '')}
${section('Due this week', dueWeek.length, taskTable(dueWeek, today, 'Nothing else is due this week.'), `Pending tasks due from today until Sunday, ${esc(longDate(end))}. They are also listed under Still pending.`)}
${section('Still pending', pending.length, taskTable(pending, today), 'Tasks with a due date first (earliest first), then tasks without a due date (latest in state first).')}
${section('Follow-ups', followups.length, followTable(followups), 'Tasks that left your list in the past week, and what happened to them.')}
<tr><td style="padding:32px"><p style="margin:0;border-top:1px solid ${C.warm};padding-top:16px;${SUB}">Generated by plm-assistant from My Outstanding Work in Fusion Manage (${esc(tenant)}).</p></td></tr>
</table></td></tr></table></body></html>`;
    return { subject, html };
}

// Complete mail as RFC 5322 message (open it in a mail client, or send it later): HTML plus the calendar files as attachments. Binary parts are base64.
function buildEml({ from, to, subject, html, attachments }) {
    const b64 = (buf) => Buffer.from(buf).toString('base64').replace(/.{1,76}/g, '$&\r\n').trimEnd();
    const id = Date.now().toString(36), mixed = `=_mixed_${id}`, related = `=_related_${id}`;
    const parts = [
        `--${mixed}`, `Content-Type: multipart/related; boundary="${related}"`, '',
        `--${related}`, 'Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: base64', '', b64(html),
        `--${related}--`,
        ...attachments.flatMap((a) => [`--${mixed}`, `Content-Type: text/calendar; charset=utf-8; method=PUBLISH; name="${a.name}"`,
            'Content-Transfer-Encoding: base64', `Content-Disposition: attachment; filename="${a.name}"`, '', b64(a.content)]),
        `--${mixed}--`, ''
    ];
    return [`From: ${from}`, `To: ${to}`, `Subject: =?UTF-8?B?${Buffer.from(subject).toString('base64')}?=`, 'MIME-Version: 1.0',
        `Content-Type: multipart/mixed; boundary="${mixed}"`, '', ...parts].join('\r\n');
}

/* ---------- run ---------- */

/**
 * opts: dryRun (default true: files only; false = also send (Power Automate webhook or SMTP, config/mail.json), honoring mode/testRecipients), sender (tests: { send({ to, name, subject, html, attachments, eml }) }), mailConfig (tests), include / exclude (user mail addresses),
 *       includeWorkspaces / excludeWorkspaces (workspace names or ids), now (Date, for tests),
 *       persist (default true: update snapshots and follow-ups; false = pure preview), dataDir/outDir (tests), waitMs/retries (refresh polling)
 */
async function run(opts = {}) {
    const dryRun = opts.dryRun !== false;
    const mc = dryRun ? null : (opts.mailConfig || mailer.loadMailConfig()), sender = dryRun ? null : (opts.sender || mailer.createSender(mc));
    const cfg = config.load();
    if (!cfg.ready) throw Object.assign(new Error('Tenant and Client ID are not configured'), { status: 400 });
    if (!cfg.impersonationReady) throw Object.assign(new Error('The digest reads every user\'s work list and needs the Server-to-Server app (run the setup skill)'), { status: 400 });
    const now = opts.now || new Date(), today = dayKey(now);
    const dataDir = opts.dataDir || tenantDataDir(cfg.tenant), outRoot = path.join(opts.outDir || OUT_DIR, today);
    const persist = opts.persist !== false;
    const include = mailSet(opts.include), exclude = mailSet(opts.exclude);
    const wsInclude = workspaceSet(opts.includeWorkspaces), wsExclude = workspaceSet(opts.excludeWorkspaces);
    const seenWs = new Set();                                                                  // every workspace id and title found in any list

    const { users, skipped } = await listUsers();
    const report = {
        ok: true, date: today, tenant: cfg.tenant, dryRun, mode: mc?.mode || null, include: include ? [...include] : null, exclude: exclude ? [...exclude] : null,
        includeWorkspaces: wsInclude ? [...wsInclude] : null, excludeWorkspaces: wsExclude ? [...wsExclude] : null, users: [], skipped, warnings: [], outDir: outRoot
    };
    if (include) for (const m of include) if (!users.some((u) => lc(u.mail) === m)) report.warnings.push(`Included address not found among active users: ${m}`);

    for (const user of users) {
        if (mc?.mode === 'test' && !mc.testRecipients.includes(lc(user.mail))) { skipped.push({ user: user.mail, reason: 'mail test mode: not in testRecipients' }); continue; }
        if (!allowed(user.mail, include, exclude)) { skipped.push({ user: user.mail, reason: include && !include.has(lc(user.mail)) ? 'not in include list' : 'in exclude list' }); continue; }
        const u = { mail: user.mail, name: user.name, newCount: 0, pendingCount: 0, followUpCount: 0, calendarFiles: 0, status: 'ok', warnings: [] };
        report.users.push(u);
        try {
            const { rows, fresh } = await fetchOutstanding(user, opts);
            const entries = rows.filter((r) => r.item && !r.item.deleted).map((r) => normalize(r, cfg.tenant));   // all workspaces: snapshots stay complete
            for (const e of entries) for (const k of wsKeys(e)) seenWs.add(k);
            const shown = entries.filter((e) => wsAllowed(e, wsInclude, wsExclude));                             // workspace filter: what the mail shows
            const { newItems, pending } = split(shown, now);
            if (!fresh) u.warnings.push('The work list could not be refreshed in time and may be out of date. Snapshots and follow-ups were not updated.');

            // follow-ups: tasks that were in the previous snapshot and are gone now (only when this list is trustworthy)
            const dir = userDir(dataDir, user.mail);
            const store = readJson(path.join(dir, 'followups.json'), { items: [] });
            const cutoff = dayKey(new Date(now.getTime() - KEEP_DAYS * DAY));
            const current = new Set(entries.map((e) => e.key));
            let tracked = store.items.filter((f) => f.removedOn > cutoff && !current.has(f.key));      // one week, and back on the list = no follow-up needed
            if (fresh) {
                const prev = previousSnapshot(dir, today);
                const known = new Set(tracked.map((f) => f.key));
                const gone = (prev?.entries || []).filter((e) => !current.has(e.key) && !known.has(e.key));
                tracked.push(...gone.map((e) => ({ ...e, removedOn: today })));
            }
            if (persist && fresh) {                                                            // state is saved even when there is nothing to send
                writeJson(path.join(dir, `${today}.json`), { takenAt: now.toISOString(), entries });
                writeJson(path.join(dir, 'followups.json'), { items: tracked });                // basic data of all workspaces, no lookups yet
                pruneSnapshots(dir, today);
            }
            // lookups (state, owners, history) only for the workspaces that are shown
            tracked = await pool(tracked.filter((f) => wsAllowed(f, wsInclude, wsExclude)), 4, async (f) => ({ ...(await followUp(f, user.mail)), removedOn: f.removedOn }));
            tracked.sort((a, b) => b.removedOn.localeCompare(a.removedOn) || a.title.localeCompare(b.title));

            u.newCount = newItems.length; u.pendingCount = pending.length; u.overdueCount = [...newItems, ...pending].filter((e) => isOverdue(e, dayKey(now))).length; u.priorityCount = [...newItems, ...pending].filter(isPriority).length; u.dueThisWeekCount = pending.filter((e) => e.due && e.due >= dayKey(now) && e.due <= weekEnd(dayKey(now))).length; u.followUpCount = tracked.length;
            if (shown.length < entries.length) u.filteredOutByWorkspace = entries.length - shown.length;
            if (!shown.length && !tracked.length) { u.status = 'nothing to send'; continue; }

            const calendar = newItems.filter((e) => e.due).map((e) => ({ name: `${safeName(e.title).slice(0, 60)}-${e.itemId}.ics`, content: buildIcs(e, cfg.tenant, now) }));
            u.calendarFiles = calendar.length;
            const { subject, html } = buildMail({ user, tenant: cfg.tenant, now, newItems, pending, followups: tracked, calendar, warnings: u.warnings });
            const eml = buildEml({ from: mc?.from || 'PLM assistant <plm-assistant@localhost>', to: `${user.name} <${user.mail}>`, subject, html, attachments: calendar });

            const out = path.join(outRoot, safeName(lc(user.mail)));
            fs.mkdirSync(out, { recursive: true });
            fs.writeFileSync(path.join(out, 'mail.html'), html);
            fs.writeFileSync(path.join(out, 'mail.eml'), eml);
            for (const c of calendar) fs.writeFileSync(path.join(out, c.name), c.content);
            writeJson(path.join(out, 'mail.json'), { to: user.mail, subject, newItems, pending, followups: tracked, calendar: calendar.map((c) => c.name) });
            u.subject = subject; u.dir = out;
            if (sender) {
                try { if (mc.delayMs && report.users.some((x) => x.sent)) await mailer.sleep(mc.delayMs); await sender.send({ to: user.mail, name: user.name, subject, html, attachments: calendar, eml }); u.sent = true; }
                catch (e) { u.sent = false; u.status = 'send failed'; u.error = String(e.message).slice(0, 300); report.ok = false; }
            }

        } catch (e) {
            u.error = e.message.slice(0, 300);
            // inactive or unlicensed accounts cannot be impersonated: reported, but not a failure of the run
            if (/Mapped user is either not present or not valid/i.test(e.message)) { u.status = 'not impersonable'; report.warnings.push(`${user.mail}: cannot be impersonated (401 mapped user not present or not valid), no mail`); }
            else { u.status = 'error'; report.ok = false; }
        }
    }
    for (const [label, set] of [['included', wsInclude], ['excluded', wsExclude]]) {
        for (const k of set || []) if (!seenWs.has(k)) report.warnings.push(`Workspace ${label} by the filter matched no outstanding work of the processed users: ${k}`);
    }
    writeJson(path.join(outRoot, 'report.json'), report);
    return report;
}

module.exports = { tenantDataDir, SUBJECT, ordinalDate, isPriority, weekEnd, run, listUsers, fetchOutstanding, normalize, split, followUp, buildIcs, buildMail, buildEml, landingUrl, mailSet, allowed, workspaceSet, wsAllowed, itemUrl, dayKey };
