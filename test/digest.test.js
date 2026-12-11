const test   = require('node:test');
const assert = require('node:assert');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');
Object.assign(process.env, { PLM_TENANT: 'mock', APS_CLIENT_ID: 'x'.repeat(30), APS_SSA_CLIENT_ID: 'y'.repeat(30), APS_SSA_CLIENT_SECRET: 'secret' });
const authPath = require.resolve('../lib/auth');
require.cache[authPath] = { exports: { getAccessToken: async () => 'tok', getSsaToken: async () => 'ssa' }, loaded: true, id: authPath };
const digest = require('../lib/digest');

const NOW = new Date('2026-12-02T12:00:00Z');
const at = (days, hours = 0) => new Date(NOW.getTime() + days * 86400000 + hours * 3600000);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'digest-'));

const row = (ws, id, title, setDate, due, wsTitle = 'Change Tasks') => ({
    milestoneDate: due ? `${due}T00:00:00.000-05:00` : undefined, workflowStateSetDate: setDate, workflowStateName: 'Open', escalated: false, delegated: false,
    item: { link: `/api/v3/workspaces/${ws}/items/${id}`, title }, workspace: { link: `/api/v3/workspaces/${ws}`, title: wsTitle }
});
const world = { mow: {}, stale: new Set(), reads: {}, items: {} };
const USERS = { 'anna@x.com': 'Anna Example', 'bob@x.com': 'Bob Builder', 'tenant_admin': null };

global.fetch = async (url, opts = {}) => {
    const u = String(url), h = opts.headers || {};
    const json = (b, status = 200) => new Response(JSON.stringify(b), { status });
    if (/\/api\/v3\/users\?/.test(u)) return json({ users: Object.keys(USERS).map((id) => ({ link: `/api/v3/users/${id}`, title: USERS[id] || id })) });
    let m = u.match(/\/api\/v3\/users\/([^/?]+)$/);
    if (m) { const id = decodeURIComponent(m[1]); return USERS[id] ? json({ email: id, displayName: USERS[id] }) : json({ message: 'boom' }, 500); }
    if (/outstanding-work$/.test(u)) {
        const who = h['X-user-id'];
        world.reads[who] = (world.reads[who] || 0) + 1;
        if (world.unmapped?.has(who)) return json({ message: 'Mapped user is either not present or not valid' }, 401);
        if (world.empty?.has(who)) return new Response(null, { status: 204 });
        const started = '2026-12-02T12:00:00.000+00:00';
        // stale users never finish the refresh; others finish from the second read on
        const updated = !world.stale.has(who) && world.reads[who] > 1 ? '2026-12-02T12:00:03.000+00:00' : '2026-12-01T12:00:00.000+00:00';
        return json({ recalculating: true, lastRecalculateStarted: started, lastRecalculateUpdate: updated, count: (world.mow[who] || []).length, outstandingWork: world.mow[who] || [] });
    }
    m = u.match(/workspaces\/(\d+)\/items\/(\d+)(\/owners|\/logs)?(\?|$)/);
    if (m) {
        const it = world.items[`${m[1]}/${m[2]}`];
        if (!it) return json({}, 404);
        if (m[3] === '/owners') return json({ owners: it.owners });
        if (m[3] === '/logs') return it.logs ? json({ items: it.logs }) : new Response(null, { status: 204 });
        return json({ currentState: { title: it.state }, deleted: false });
    }
    return json({}, 404);
};

const opts = (extra = {}) => ({ dataDir: extra.dataDir, outDir: extra.outDir, waitMs: 1, retries: 2, ...extra });

test('mailSet and allowed match on mail address, case-insensitively, include first then exclude', () => {
    const inc = digest.mailSet('Anna@X.com; bob@x.com');
    assert.deepEqual([...inc], ['anna@x.com', 'bob@x.com']);
    assert.equal(digest.mailSet(''), null);
    assert.equal(digest.allowed('ANNA@x.com', inc, null), true);
    assert.equal(digest.allowed('carl@x.com', inc, null), false);
    assert.equal(digest.allowed('anna@x.com', inc, digest.mailSet(['anna@x.com'])), false);
    assert.equal(digest.allowed('carl@x.com', null, digest.mailSet('anna@x.com')), true);
});

test('split: new means state set within 24 hours (compared as instants), sorted by due date first, then no due date by latest state change', () => {
    const tenant = 'mock';
    const e = (id, set, due) => digest.normalize(row(5, id, `T${id}`, set, due), tenant);
    const entries = [
        e(1, '2026-12-01T09:00:00.000-05:00'),                       // 14:00Z yesterday: 22 h ago -> new
        e(2, '2026-12-01T06:00:00.000-05:00'),                       // 11:00Z yesterday: 25 h ago -> pending
        e(3, '2026-11-20T06:00:00.000-05:00', '2026-12-10'),
        e(4, '2026-11-21T06:00:00.000-05:00', '2026-11-30')          // overdue
    ];
    entries.push(e(5, '2026-11-25T06:00:00.000-05:00'));            // no due date, older than 2
    const { newItems, pending } = digest.split(entries, NOW);
    assert.deepEqual(newItems.map((x) => x.itemId), ['1']);
    assert.deepEqual(pending.map((x) => x.itemId), ['4', '3', '2', '5']);
});

test('ics: all-day event on the due date with a stable UID and folded lines', () => {
    const entry = digest.normalize(row(5, 7, 'A very long title, with; special characters ' + 'x'.repeat(80), '2026-12-02T01:00:00.000-05:00', '2026-12-31'), 'mock');
    const ics = digest.buildIcs(entry, 'mock', NOW);
    assert.match(ics, /UID:mock-5-7@plm-assistant/);
    assert.match(ics, /DTSTART;VALUE=DATE:20261231/);
    assert.match(ics, /DTEND;VALUE=DATE:20270101/);
    assert.match(ics, /SUMMARY:Due: A very long title\\, with\\; special/);
    for (const line of ics.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, `line too long: ${line}`);
});

test('sending: test mode mails only the test recipients, dry run sends nothing', async () => {
    const mk = () => { world.mow = { 'anna@x.com': [row(5, 101, 'Fresh', '2026-12-02T03:00:00.000-05:00')], 'bob@x.com': [row(5, 103, 'Bob task', '2026-12-02T03:00:00.000-05:00')] }; };
    const sent = [], sender = { send: async (m) => { sent.push({ raw: m.eml, to: m.to }); } };
    const mailConfig = { from: 'PLM assistant <plm@x.com>', mode: 'test', testRecipients: ['anna@x.com'] };
    mk();
    const dry = await digest.run(opts({ dataDir: tmp(), outDir: tmp(), now: NOW, sender }));
    assert.equal(sent.length, 0); assert.equal(dry.dryRun, true);
    mk();
    const r = await digest.run(opts({ dataDir: tmp(), outDir: tmp(), now: NOW, dryRun: false, sender, mailConfig }));
    assert.deepEqual(sent.map((s) => s.to), ['anna@x.com']);
    assert.equal(r.users[0].sent, true); assert.equal(r.dryRun, false);
    assert.ok(r.skipped.some((s) => s.user === 'bob@x.com' && /test mode/.test(s.reason)));
    mk();
    const failing = { send: async () => { throw new Error('smtp down'); } };
    const f = await digest.run(opts({ dataDir: tmp(), outDir: tmp(), now: NOW, dryRun: false, sender: failing, mailConfig: { ...mailConfig, mode: 'all' } }));
    assert.equal(f.ok, false); assert.ok(f.users.every((u) => u.status === 'send failed' && /smtp down/.test(u.error)));
});

test('run: filters, new/pending split, calendar files, unreadable users are reported', async () => {
    const dataDir = tmp(), outDir = tmp();
    world.mow = {
        'anna@x.com': [row(5, 101, 'Fresh task', '2026-12-02T03:00:00.000-05:00', '2026-12-20'), row(5, 102, 'Old task', '2026-11-25T03:00:00.000-05:00')],
        'bob@x.com' : [row(5, 103, 'Bob task', '2026-12-02T03:00:00.000-05:00')]
    };
    const r = await digest.run(opts({ dataDir, outDir, now: NOW, exclude: 'bob@x.com' }));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.users.map((x) => x.mail), ['anna@x.com']);
    assert.ok(r.skipped.some((s) => s.user === 'tenant_admin' && /not readable/.test(s.reason)));
    assert.ok(r.skipped.some((s) => s.user === 'bob@x.com' && /exclude/.test(s.reason)));
    const a = r.users[0];
    assert.equal(a.newCount, 1); assert.equal(a.pendingCount, 1); assert.equal(a.calendarFiles, 1);
    const files = fs.readdirSync(a.dir);
    assert.ok(files.includes('mail.html') && files.includes('mail.eml') && files.some((f) => f.endsWith('.ics')));
    const html = fs.readFileSync(path.join(a.dir, 'mail.html'), 'utf8');
    assert.match(html, /itemDetails\?view=full[^"]*MOCK%2C5%2C101/);                 // link to open the task
    assert.match(html, /New in the past 24 hours <span[^>]*>1<\/span>/);
    assert.match(fs.readFileSync(path.join(a.dir, 'mail.eml'), 'utf8'), /Content-Type: text\/calendar/);

    const only = await digest.run(opts({ dataDir: tmp(), outDir: tmp(), now: NOW, include: ['bob@x.com', 'nobody@x.com'] }));
    assert.deepEqual(only.users.map((x) => x.mail), ['bob@x.com']);
    assert.ok(only.warnings.some((w) => /nobody@x.com/.test(w)));
});

test('follow-ups: removed tasks show owner and action, are kept for a week, then dropped', async () => {
    const dataDir = tmp(), outDir = tmp();
    world.stale.clear(); world.reads = {};
    world.items['5/102'] = {
        state: 'Approved',
        owners: [{ shortDesc: 'Bob Builder', longDesc: 'bob@x.com', ownerType: 'PRIMARY' }],
        logs: [{ action: { shortName: 'Workflow Action' }, description: 'Workflow action: Approve', timeStamp: '2026-12-02T08:00:00.000-05:00', user: { title: 'Bob Builder', email: 'bob@x.com' } }]
    };
    world.items['5/104'] = { state: 'Open', owners: [{ shortDesc: 'Carl', longDesc: 'carl@x.com', ownerType: 'PRIMARY' }], logs: null };      // no history (204)
    const anna = (...rows) => { world.mow = { 'anna@x.com': rows }; world.reads = {}; };

    // day 1: two tasks, first run has no snapshot, so no follow-ups
    anna(row(5, 102, 'Task A', '2026-11-30T03:00:00.000-05:00'), row(5, 104, 'Task B', '2026-11-30T03:00:00.000-05:00'), row(5, 105, 'Task C', '2026-11-30T03:00:00.000-05:00'));
    let r = await digest.run(opts({ dataDir, outDir, now: at(0), include: 'anna@x.com' }));
    assert.equal(r.users[0].followUpCount, 0);

    // day 2: A and B left the list
    anna(row(5, 105, 'Task C', '2026-11-30T03:00:00.000-05:00'));
    r = await digest.run(opts({ dataDir, outDir, now: at(1), include: 'anna@x.com' }));
    assert.equal(r.users[0].followUpCount, 2);
    const mail = JSON.parse(fs.readFileSync(path.join(r.users[0].dir, 'mail.json'), 'utf8'));
    const A = mail.followups.find((f) => f.itemId === '102'), B = mail.followups.find((f) => f.itemId === '104');
    assert.equal(A.currentState, 'Approved');
    assert.equal(A.responsible[0].name, 'Bob Builder');
    assert.equal(A.action.name, 'Approve'); assert.equal(A.action.byOther, true);
    assert.equal(B.action, null);                                                   // 204 history: no action yet
    assert.match(fs.readFileSync(path.join(r.users[0].dir, 'mail.html'), 'utf8'), /<strong>Approve<\/strong><br><span[^>]*>by Bob Builder, /);
    assert.match(fs.readFileSync(path.join(r.users[0].dir, 'mail.html'), 'utf8'), /No action yet/);

    // day 5: still listed (kept for a week), no duplicates
    r = await digest.run(opts({ dataDir, outDir, now: at(4), include: 'anna@x.com' }));
    assert.equal(r.users[0].followUpCount, 2);

    // a task that comes back on the list is no longer a follow-up
    anna(row(5, 105, 'Task C', '2026-11-30T03:00:00.000-05:00'), row(5, 102, 'Task A', '2026-12-05T03:00:00.000-05:00'));
    r = await digest.run(opts({ dataDir, outDir, now: at(5), include: 'anna@x.com' }));
    assert.equal(r.users[0].followUpCount, 1);

    // day 9: removed on day 2, so older than a week
    anna(row(5, 105, 'Task C', '2026-11-30T03:00:00.000-05:00'), row(5, 102, 'Task A', '2026-12-05T03:00:00.000-05:00'));
    r = await digest.run(opts({ dataDir, outDir, now: at(9), include: 'anna@x.com' }));
    assert.equal(r.users[0].followUpCount, 0);
});

test('a list that could not be refreshed is flagged and never saved as snapshot', async () => {
    const dataDir = tmp(), outDir = tmp();
    world.stale = new Set(['anna@x.com']); world.reads = {};
    world.mow = { 'anna@x.com': [row(5, 201, 'Task', '2026-11-30T03:00:00.000-05:00')] };
    const r = await digest.run(opts({ dataDir, outDir, now: NOW, include: 'anna@x.com' }));
    assert.match(r.users[0].warnings[0], /may be out of date/);
    assert.equal(fs.existsSync(path.join(dataDir, 'anna@x.com')), false);
    assert.match(fs.readFileSync(path.join(r.users[0].dir, 'mail.html'), 'utf8'), /may be out of date/);
    world.stale.clear();
});

test('persist false previews without touching the state', async () => {
    const dataDir = tmp(), outDir = tmp();
    world.reads = {}; world.mow = { 'anna@x.com': [row(5, 301, 'Task', '2026-11-30T03:00:00.000-05:00')] };
    await digest.run(opts({ dataDir, outDir, now: NOW, include: 'anna@x.com', persist: false }));
    assert.equal(fs.existsSync(path.join(dataDir, 'anna@x.com')), false);
});

test('workspace filter: names (with spaces) or ids, include then exclude, snapshots stay complete', async () => {
    const ws = digest.workspaceSet('Change Tasks; 7');
    assert.deepEqual([...ws], ['change tasks', '7']);
    assert.deepEqual([...digest.workspaceSet(['Problem Reports'])], ['problem reports']);
    const e = (id, wsId, title) => digest.normalize(row(wsId, id, 'T', '2026-12-01T00:00:00.000-05:00', null, title), 'mock');
    assert.equal(digest.wsAllowed(e(1, 5, 'Change Tasks'), ws, null), true);
    assert.equal(digest.wsAllowed(e(1, 7, 'Audits'), ws, null), true);                       // by id
    assert.equal(digest.wsAllowed(e(1, 9, 'Audits'), ws, null), false);
    assert.equal(digest.wsAllowed(e(1, 5, 'Change Tasks'), ws, digest.workspaceSet('5')), false);
    assert.equal(digest.wsAllowed(e(1, 9, 'Audits'), null, digest.workspaceSet('audits')), false);

    const dataDir = tmp(), outDir = tmp();
    world.stale.clear(); world.reads = {};
    world.items['5/402'] = { state: 'Done', owners: [], logs: null };
    world.items['9/403'] = { state: 'Done', owners: [], logs: null };
    const list = (...rows) => { world.mow = { 'anna@x.com': rows }; world.reads = {}; };
    const all = [row(5, 402, 'Task', '2026-11-28T03:00:00.000-05:00'), row(9, 403, 'Audit', '2026-11-28T03:00:00.000-05:00', null, 'Audits'), row(5, 404, 'Stay', '2026-11-28T03:00:00.000-05:00')];

    list(...all);
    let r = await digest.run(opts({ dataDir, outDir, now: at(0), include: 'anna@x.com', excludeWorkspaces: 'Audits' }));
    assert.equal(r.users[0].pendingCount, 2); assert.equal(r.users[0].filteredOutByWorkspace, 1);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'anna@x.com', `${digest.dayKey(at(0))}.json`), 'utf8')).entries.length, 3);   // snapshot has all workspaces

    // both tasks left the list; only the one in a shown workspace is looked up and listed
    list(row(5, 404, 'Stay', '2026-11-28T03:00:00.000-05:00'));
    r = await digest.run(opts({ dataDir, outDir, now: at(1), include: 'anna@x.com', excludeWorkspaces: 'Audits' }));
    assert.equal(r.users[0].followUpCount, 1);
    // later without the filter: the Audits task is still tracked, no false loss from the earlier filtered run
    r = await digest.run(opts({ dataDir, outDir, now: at(2), include: 'anna@x.com' }));
    assert.equal(r.users[0].followUpCount, 2);

    // include list + warning for entries that match nothing
    r = await digest.run(opts({ dataDir: tmp(), outDir: tmp(), now: NOW, include: 'anna@x.com', includeWorkspaces: ['Audits', 'Nope'] }));
    assert.ok(r.warnings.some((w) => /nope/.test(w)));
    assert.deepEqual(r.includeWorkspaces, ['audits', 'nope']);
});

test('mail uses Arial, Autodesk colors, no logo and no Hello Yellow outside the black header', async () => {
    const dataDir = tmp(), outDir = tmp();
    world.reads = {}; world.stale.clear();
    world.mow = { 'anna@x.com': [row(5, 501, 'Overdue one', '2026-12-02T03:00:00.000-05:00', '2026-11-18'), row(5, 502, 'Old', '2026-11-20T03:00:00.000-05:00')] };
    const r = await digest.run(opts({ dataDir, outDir, now: NOW, include: 'anna@x.com' }));
    const html = fs.readFileSync(path.join(r.users[0].dir, 'mail.html'), 'utf8');
    const eml = fs.readFileSync(path.join(r.users[0].dir, 'mail.eml'), 'utf8');
    assert.match(html, /font:[^"]*Arial,Helvetica,sans-serif/);
    assert.doesNotMatch(html, /Artifakt/);
    assert.doesNotMatch(html, /<img/);                                                    // no logo
    assert.match(html, /<a href="https:\/\/mock\.autodeskplm360\.net\/"[^>]*>Find your latest outstanding work list in PLM<\/a>/);   // landing page link
    assert.match(html, /<h1[^>]*>Your Daily PLM Task Report<\/h1>/);                      // date only in the subtitle
    assert.match(html, /Overdue/);
    assert.match(html, /2 December 2026/);
    assert.doesNotMatch(eml, /Content-ID/);
    assert.match(eml, /multipart\/related/);
    // Hello Yellow (#FFFF00) is only used for the numbers in the black header
    const yellow = html.match(/#FFFF00/gi) || [];
    assert.equal(yellow.length, 5);   // one number per counter (new, pending, overdue, urgent processes, follow-ups)
    for (const m of html.matchAll(/[^>]*#FFFF00[^<]*/g)) assert.match(m[0], /font:bold 36px/);
});

test('priority process types are highlighted in the mail', () => {
    const mk = (id, ws) => digest.normalize({ ...row(5, id, `T${id}`, '2026-12-02T01:00:00.000-05:00'), workspace: { link: '/api/v3/workspaces/5', title: ws } }, 'mock');
    for (const ws of ['Change Requests', 'Change Orders', 'Problem Reports', 'Change Tasks', 'Lean Change Orders']) assert.equal(digest.isPriority(mk(1, ws)), true, ws);
    assert.equal(digest.isPriority(mk(2, 'Suppliers')), false);
    assert.equal(digest.isPriority(mk(3, 'Document Change Order')), false);
    const user = { name: 'A', mail: 'a@x.com' };
    const mail = (e) => digest.buildMail({ user, tenant: 'mock', now: NOW, newItems: [e], pending: [], followups: [], calendar: [], warnings: [] }).html;
    assert.match(mail(mk(1, 'Problem Reports')), /Highlighted rows are more urgent/);
    assert.match(mail(mk(1, 'Problem Reports')), /Priority: Problem Reports/);
    assert.match(mail(mk(1, 'Problem Reports')), />1<\/div><div[^>]*>Urgent processes</);
    assert.match(mail(mk(2, 'Suppliers')), />0<\/div><div[^>]*>Urgent processes</);
    assert.doesNotMatch(mail(mk(2, 'Suppliers')), /Highlighted rows|Priority:/);
});

test('due this week, overdue counter and sorting in the mail', () => {
    assert.equal(digest.weekEnd('2026-12-02'), '2026-12-06');   // Wednesday -> Sunday
    assert.equal(digest.weekEnd('2026-12-06'), '2026-12-06');   // Sunday stays
    const e = (id, set, due) => digest.normalize(row(5, id, `T${id}`, set, due), 'mock');
    const old = '2026-11-01T06:00:00.000-05:00';
    const { newItems, pending } = digest.split([e(1, '2026-12-02T01:00:00.000-05:00', '2026-12-01'), e(2, old), e(3, old, '2026-12-05'), e(4, old, '2026-12-03'), e(5, old, '2026-12-20'), e(6, old, '2026-11-20')], NOW);   // T1 new + overdue
    assert.deepEqual(pending.map((x) => x.itemId), ['6', '4', '3', '5', '2']);                  // due dates ascending, then no due date
    const html = digest.buildMail({ user: { name: 'A', mail: 'a@x.com' }, tenant: 'mock', now: NOW, newItems, pending, followups: [], calendar: [], warnings: [] }).html;
    assert.match(html, />2<\/div><div[^>]*>Overdue</);                                  // T1 and T6
    const week = html.slice(html.indexOf('Due this week'), html.indexOf('Still pending <span'));
    assert.deepEqual([...week.matchAll(/>T(\d)</g)].map((m) => m[1]), ['4', '3']);   // due 12-03 then 12-05 (T5 later, T6 overdue, T2 none)
});

test('power automate transport: payload, attachments, retries, config', async () => {
    const mailer = require('../lib/mailer');
    const calls = []; let n = 0;
    const fetchFn = async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); n++; return n === 1 ? { ok: false, status: 502, text: async () => 'bad gateway' } : { ok: true, status: 200, text: async () => '' }; };
    const mc = { webhookUrl: 'https://flow.example/hook', secret: 's3cret' };
    await mailer.powerAutomateSender(mc, fetchFn).send({ to: 'a@x.com', name: 'Anna', subject: 'S', html: '<p>x</p>', attachments: [{ name: 'a.ics', content: 'BEGIN' }] });
    assert.equal(calls.length, 2);                                                               // retried after the 502
    assert.deepEqual(calls[1].body, { secret: 's3cret', to: 'a@x.com', toName: 'Anna', subject: 'S', html: '<p>x</p>', attachments: [{ Name: 'a.ics', ContentBytes: 'BEGIN' }] });
    const bad = async () => ({ ok: false, status: 400, text: async () => 'invalid' });
    await assert.rejects(() => mailer.powerAutomateSender(mc, bad).send({ to: 'a@x.com', subject: '', html: '', attachments: [] }), /answered 400/);

    const f = path.join(tmp(), 'mail.json');
    fs.writeFileSync(f, JSON.stringify({ transport: 'powerautomate', webhookUrl: 'https://flow.example/hook', mode: 'test', testRecipients: ['A@x.com'] }));
    const c = mailer.loadMailConfig(f);
    assert.equal(c.transport, 'powerautomate'); assert.deepEqual(c.testRecipients, ['a@x.com']);
    fs.writeFileSync(f, JSON.stringify({ transport: 'powerautomate', webhookUrl: 'http://insecure', mode: 'all' }));
    assert.throws(() => mailer.loadMailConfig(f), /webhookUrl/);

});

test('subject is constant and the date appears once, in the subtitle', () => {
    assert.deepEqual(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-31'].map(digest.ordinalDate),
        ['Dec 1st, 2026', 'Dec 2nd, 2026', 'Dec 3rd, 2026', 'Dec 4th, 2026', 'Dec 11th, 2026', 'Dec 12th, 2026', 'Dec 13th, 2026', 'Dec 21st, 2026', 'Dec 22nd, 2026', 'Dec 23rd, 2026', 'Dec 31st, 2026']);
    const m = digest.buildMail({ user: { name: 'A', mail: 'a@x.com' }, tenant: 'mock', now: NOW, newItems: [], pending: [], followups: [], calendar: [], warnings: [] });
    assert.equal(m.subject, 'Your Daily PLM Task Report');
    assert.match(m.html, />Your Daily PLM Task Report</); assert.doesNotMatch(m.html, /Report of/); assert.match(m.html, /A, 2 December 2026/);
});

test('state folders are per tenant', () => {
    const a = digest.tenantDataDir('tenantA'), b = digest.tenantDataDir('tenantB');
    assert.notEqual(a, b);
    assert.equal(path.basename(a), 'tenantA'); assert.equal(path.basename(path.dirname(a)), 'digest');
});

test('empty answer counts as no work, users that cannot be impersonated do not fail the run', async () => {
    world.mow = { 'anna@x.com': [row(5, 101, 'Fresh', '2026-12-02T03:00:00.000-05:00')], 'bob@x.com': [], 'carl@x.com': [] };
    world.empty = new Set(['bob@x.com']); world.unmapped = new Set(['carl@x.com']); USERS['carl@x.com'] = 'Carl Cannot';
    try {
        const r = await digest.run(opts({ dataDir: tmp(), outDir: tmp(), now: NOW }));
        const by = Object.fromEntries(r.users.map((u) => [u.mail, u]));
        assert.equal(by['bob@x.com'].status, 'nothing to send');
        assert.equal(by['carl@x.com'].status, 'not impersonable');
        assert.equal(by['anna@x.com'].status, 'ok');
        assert.equal(r.ok, true);
        assert.ok(r.warnings.some((w) => /carl@x.com.*cannot be impersonated/.test(w)));
    } finally { world.empty = null; world.unmapped = null; delete USERS['carl@x.com']; }
});
