const test   = require('node:test');
const assert = require('node:assert');
const fs     = require('fs');
const os     = require('os');
const path   = require('path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'extract-test-'));
process.env.PLM_TENANT = 'mock'; process.env.APS_CLIENT_ID = 'x'.repeat(30); process.env.TENANT_EXTRACT_DIR = TMP;
require.cache[require.resolve('../lib/auth')] = { exports: { getAccessToken: async () => 'tok' }, loaded: true, id: require.resolve('../lib/auth') };
const extract = require('../lib/tenantextract');
const compare = require('../lib/tenantcompare');
const explorer = require('../lib/tenantexplorer');
const excel = require('../lib/tenantexcel');

const state = { code: 'function lib() { return 1; }', release: '12.1.1-1', formula: true, groupUsers: ['u1'], pickValues: ['Red', 'Blue'], sys: [{ timestamp: '2026-01-02T10:00:00.000-05:00', action: 'Edit Item', description: 'b', user: { link: '/api/v3/users/u1', title: 'User One' } }, { timestamp: '2026-01-01T10:00:00.000-05:00', action: 'Create Item', description: 'a' }] };
const json = (b, status = 200) => new Response(b === null ? '' : JSON.stringify(b), { status });
const F = (id, formula) => ({ __self__: `/api/v3/workspaces/1/views/1/fields/${id}`, name: id, type: { link: '/api/v3/field-types/4', title: 'Single Line Text' }, editability: 'ALWAYS', formulaField: formula, picklist: null });

global.fetch = async (url) => {
    const u = String(url).replace('https://mock.autodeskplm360.net', '');
    if (u === '/version.txt') return new Response(`source-rev=abc\nbuild-date=today\ncurrent-branch=${state.release}\n`);
    if (u.includes('/general-settings')) return json({ items: [{ type: 'REVISION_CONTROL', asyncRevisioning: false, __self__: 'x' }] });
    if (u.startsWith('/api/v3/workspaces?')) return json({ items: [{ link: '/api/v3/workspaces/1', title: 'Items', systemName: 'WS_ITEMS', category: { name: 'Dev', icon: 'i.png', displayOrder: 1 }, displayOrder: 1 }] });
    if (u === '/api/v3/workspaces/1') return json({ name: 'Items', systemName: 'WS_ITEMS', description: 'd', type: '/api/v3/workspace-types/6', category: { name: 'Dev' } });
    if (u === '/api/v3/workspaces/1/tabs') return json([{ displayOrder: 1, key: 'Item Details', viewId: 1, workspaceTabName: 'ITEM_DETAILS', actionName: '/itemDetails' }, { displayOrder: 2, key: 'Grid', viewId: 13, workspaceTabName: 'PART_GRID', actionName: '/grid' }]);
    if (u === '/api/v3/workspaces/1/sections') return json([{ link: '/api/v3/workspaces/1/sections/5', title: 'Basics' }]);
    if (u === '/api/v3/workspaces/1/sections/5') return json({ sectionType: 'FIELDCONTAINER', displayOrder: 1, fields: [{ link: '/api/v3/workspaces/1/views/1/fields/TITLE' }, { link: '/api/v3/workspaces/1/views/1/fields/TOTAL' }] });
    if (u.startsWith('/api/v3/workspaces/1/fields')) return json({ fields: [F('TITLE', false), F('TOTAL', state.formula)] });
    if (u === '/api/v3/workspaces/1/views/13/fields') return json({ fields: [F('GRIDCALC', true)] });
    if (u === '/api/v3/workspaces/1/workflows/1/states') return json({ states: [{ __self__: '/api/v3/workspaces/1/workflows/1/states/7', name: 'Draft', coordinateX: Math.random() }] });
    if (u === '/api/v3/workspaces/1/workflows/1/transitions') return json([{ __self__: '/api/v3/workspaces/1/workflows/1/transitions/9', urn: 'urn:x', name: 'Release', fromState: { link: '/api/v3/workspaces/1/workflows/1/states/7', title: 'Draft' }, actionScript: { link: '/api/v3/scripts/11', urn: 'urn:y', title: 'WF Actions' }, workspace: { link: '/api/v3/workspaces/1' } }]);
    if (u === '/api/v3/workspaces/1/scripts') return json({ scripts: [{ __self__: '/api/v3/workspaces/1/scripts/11', uniqueName: 'WF Actions', scriptType: 'ACTION', scriptBehaviorType: 'ON_EDIT', version: 2, dependsOn: [] }] });
    if (u === '/api/v3/workspaces/1/views/10/related-workspaces') return json({ workspaces: [{ link: '/api/v3/workspaces/2', title: 'Requirements' }] });
    if (/\/views\/\d+\/related-workspaces$/.test(u)) return json(null);
    if (u === '/api/v3/scripts') return json({ scripts: [{ __self__: '/api/v3/scripts/10', uniqueName: 'Lib', scriptType: 'LIBRARY', version: 1, dependsOn: [] }, { __self__: '/api/v3/scripts/11', uniqueName: 'WF Actions', scriptType: 'ACTION', version: 2, dependsOn: [{ link: '/api/v3/scripts/10', title: 'Lib' }] }] });
    if (u === '/api/v3/scripts/10') return json({ code: state.code });
    if (u === '/api/v3/scripts/11') return json({ code: 'lib();\r\nvar a = 1;' });
    if (u.startsWith('/api/v3/users?')) return json({ users: [{ link: '/api/v3/users/u1', title: 'User One' }] });
    if (u === '/api/v3/users/u1') return json({ userId: 'u1', displayName: 'User One', email: 'u1@x.com', active: 'Y', lastLoginTime: Date.now(), licenseType: { title: 'Standard' } });
    if (u.startsWith('/api/v3/groups?')) return json({ groups: [{ __self__: '/api/v3/groups/5', shortName: 'Admins', longName: 'A' }] });
    if (u.startsWith('/api/v3/groups/5/users')) return json({ items: state.groupUsers.map((userId) => ({ userId, __self__: '/api/v3/users/' + userId })) });
    if (u.startsWith('/api/v3/groups/5/roles')) return json({ items: [{ __self__: '/api/v3/roles/3', shortName: 'Editor', workspaceUrn: 'urn:adsk.plm:tenant.workspace:MOCK.1' }] });
    if (u.startsWith('/api/v3/groups/5/workspaces')) return json({ items: [{ link: '/api/v3/workspaces/1', title: 'Items', permissions: ['Update', 'Read'] }] });
    if (u.startsWith('/api/v3/roles?')) return json({ items: [{ __self__: '/api/v3/roles/3', shortName: 'Editor', workspaceUrn: 'urn:adsk.plm:tenant.workspace:MOCK.1', permissions: [{ name: 'b.perm' }, { name: 'a.perm' }] }] });
    if (u === '/api/v3/permissions') return json({ permissions: [{ link: '/api/v3/permissions/1', name: 'a.perm', title: 'A', type: 'WORKSPACE' }] });
    if (u === '/api/rest/v1/setups/picklists') return json({ list: { picklist: [{ id: 'CUSTOM_LOOKUP_COLORS', name: 'Colors', view: false }, { id: 'CUSTOM_LOOKUP_WS_ITEMS', name: '[WS] Items', workspaceId: 1 }] } });
    if (u === '/api/rest/v1/setups/picklists/CUSTOM_LOOKUP_COLORS') return json({ picklist: { id: 'CUSTOM_LOOKUP_COLORS', values: state.pickValues.map((label, i) => ({ id: String(i + 1), label })) } });
    if (u.includes('/system-logs?')) { const off = Number(/offset=(\d+)/.exec(u)[1]); return json({ items: state.sys.slice(off, off + 250) }); }
    if (u.includes('/setup-logs?')) return json({ items: [] });
    return json({ message: 'not found' }, 404);
};

test('extract writes a complete, deterministic configuration', async () => {
    const r1 = await extract.run();
    assert.equal(r1.tenantVersion.release, '12.1.1-1');
    assert.equal(r1.counts.workspaces, 1);
    assert.equal(r1.counts.computedFields, 2);        // TOTAL (details) + GRIDCALC (grid)
    assert.equal(r1.counts.scriptDependencies, 1);
    assert.equal(r1.warnings.length, 0);
    const d = r1.dir, rd = (p) => JSON.parse(fs.readFileSync(path.join(d, p), 'utf8'));
    const ws = fs.readdirSync(path.join(d, 'workspaces'))[0];
    assert.equal(ws, '1-ws-items');
    assert.equal(rd(`workspaces/${ws}/fields.json`).find((f) => f.id === 'TOTAL').section, 'Basics');
    assert.deepEqual(rd(`workspaces/${ws}/workflow-transitions.json`)[0].actionScript, { id: 11, title: 'WF Actions' });
    assert.equal(JSON.stringify(rd(`workspaces/${ws}/workflow-states.json`)).includes('coordinate'), false);   // diagram layout is not configuration
    assert.deepEqual(rd('roles.json')[0].permissions, ['a.perm', 'b.perm']);
    assert.equal(rd('users.json')[0].lastLoginTime, undefined);   // volatile
    assert.deepEqual(rd('scripts/usage.json').usages.map((u) => u.via).sort(), ['transition', 'workspace']);
    assert.equal(rd('workspace-relationships.json')[0].relatedWorkspaceName, 'Requirements');
    assert.equal(rd('menu-categories.json')[0].name, 'Dev');
    assert.ok(fs.readFileSync(path.join(d, 'scripts', rd('scripts/index.json')[0].sourceFile), 'utf8').includes('function lib'));
    assert.equal(extract.listExtracts('mock').length, 1);
    assert.deepEqual(rd('picklists.json').map((p) => [p.id, p.values && p.values.length]), [['CUSTOM_LOOKUP_COLORS', 2], ['CUSTOM_LOOKUP_WS_ITEMS', null]]);
    assert.deepEqual(rd('logs/system-log.json').map((e) => e.timestamp), ['2026-01-01T15:00:00.000Z', '2026-01-02T15:00:00.000Z']);   // all entries on the first run, oldest first, in UTC
    assert.equal(r1.counts.systemLogEntries, 2);

    // an unchanged tenant gives an identical extract (apart from the manifest) and an empty comparison
    const r2 = await extract.run();
    assert.notEqual(r2.timestamp, r1.timestamp);
    const rep = compare.run({});
    assert.equal(rep.totals.total, 0);
    assert.equal(r2.counts.systemLogEntries, 0);   // logs: only entries since the previous extract
});

test('comparison reports added, removed and changed configuration', async () => {
    state.code = 'function lib() { return 2; }\nfunction more() {}'; state.release = '12.2.0-9'; state.formula = false; state.groupUsers = []; state.pickValues = ['Red', 'Green'];
    state.sys.unshift({ timestamp: '2026-01-03T10:00:00.000-05:00', action: 'Edit Item', description: 'c' });
    const r3 = await extract.run();
    assert.equal(r3.counts.systemLogEntries, 1);
    assert.equal(JSON.parse(fs.readFileSync(path.join(r3.dir, 'logs/system-log.json'), 'utf8'))[0].description, 'c');
    const rep = compare.run({});
    const area = (k) => rep.areas.find((a) => a.key === k);
    assert.equal(rep.from.tenantVersion, '12.1.1-1'); assert.equal(rep.to.tenantVersion, '12.2.0-9');
    assert.equal(area('tenant').changed, 1);
    assert.equal(area('scripts').changed, 1);
    assert.equal(area('computed').removed, 1);
    assert.equal(area('user-groups').removed, 1);
    assert.equal(area('picklists').changed, 1);
    const full = JSON.parse(fs.readFileSync(rep.jsonReport, 'utf8'));
    const src = full.areas.find((a) => a.key === 'scripts').changes[0].details.find((d) => d.path === 'source').source;
    assert.ok(src.some(([t, l]) => t === '+' && l.includes('more')));
    const html = fs.readFileSync(rep.htmlReport, 'utf8');
    assert.ok(html.includes('Tenant configuration changes') && html.includes('12.2.0-9'));
});

test('comparison needs two different extracts', () => {
    assert.throws(() => compare.run({ from: 'nope', to: 'latest' }), /not found/);
});

test('explorer model, accumulated logs and Excel export', async () => {
    const all = extract.listExtracts('mock'), latest = all[all.length - 1].timestamp;
    const logs = explorer.loadLogs(latest);
    assert.equal(logs.system.length, 3);                       // 2 on the first extract, none on the second, 1 on the third
    assert.equal(logs.extracts.length, all.length);
    assert.equal(explorer.loadLogs(all[0].timestamp).system.length, 2);   // history up to an older extract
    const model = explorer.loadModel(latest);
    assert.equal(model.workspaces[0].fields.length, 2);
    assert.ok(explorer.scriptSource(latest, 10).includes('more'));
    assert.throws(() => explorer.loadModel('../../etc'), /Invalid/);
    const file = await excel.exportExcel(latest);
    const ExcelJS = require('exceljs'), wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(file);
    const names = wb.worksheets.map((w) => w.name);
    for (const n of ['Workspaces', 'Workflow transitions', 'Scripts', 'Picklist values', 'Security matrix', 'System log', 'Setup log']) assert.ok(names.includes(n), n);
    assert.equal(wb.getWorksheet('System log').rowCount, 4);   // header + 3 entries
});

test('extract title is appended to the folder name and shown in the list and the comparison', async () => {
    const r = await extract.run({ title: '  Before release: 2026.2 / ../x  ' });
    assert.match(r.timestamp, /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z(-\d+)? Before-release-2026-2-x$/);
    assert.equal(r.title, 'Before release: 2026.2 / ../x');
    assert.ok(extract.STAMP_RE.test(r.timestamp));
    const listed = extract.listExtracts('mock').find((e) => e.timestamp === r.timestamp);
    assert.equal(listed.title, 'Before release: 2026.2 / ../x');
    assert.ok(!extract.STAMP_RE.test('2026-01-01T00-00-00Z ../../etc'));
    assert.ok(!extract.STAMP_RE.test('2026-01-01T00-00-00Z_Title'));
    const plain = await extract.run({});
    assert.equal(plain.title, null);
    assert.ok(!plain.timestamp.includes(' '));
    const rep = compare.run({ from: r.timestamp, to: plain.timestamp });
    assert.equal(rep.from.title, 'Before release: 2026.2 / ../x');
    assert.equal(explorer.find(r.timestamp).dir, listed.dir);
});

test('changes carry the workspace and the type of change', async () => {
    const before = await extract.run({});
    state.formula = !state.formula;
    const after = await extract.run({});
    const rep = compare.compareExtracts(extract.listExtracts('mock').find((e) => e.timestamp === before.timestamp).dir, extract.listExtracts('mock').find((e) => e.timestamp === after.timestamp).dir);
    const ch = rep.areas.flatMap((a) => a.changes).filter((c) => c.kind === 'changed' && c.workspaceId != null);
    assert.ok(ch.length > 0 && ch.every((c) => c.details.every((d) => compare.CATEGORIES.includes(d.category))));
    assert.equal(compare.classify({ path: 'displayOrder' }), 'Sequence and layout');
    assert.equal(compare.classify({ path: 'validators' }), 'Validation');
    assert.equal(compare.classify({ path: 'visibility' }), 'Visibility and editability');
    assert.equal(compare.classify({ path: 'customLabel' }), 'Labels and descriptions');
    state.formula = !state.formula;
});
