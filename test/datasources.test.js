const test   = require('node:test');
const assert = require('node:assert');
process.env.PLM_TENANT = 'mock'; process.env.APS_CLIENT_ID = 'x'.repeat(30);
require.cache[require.resolve('../lib/auth')] = { exports: { getAccessToken: async () => 'tok' }, loaded: true, id: require.resolve('../lib/auth') };
const ds = require('../lib/datasources');

const posts = [];
const item = (n, title, state) => ({ __self__: `/api/v3/workspaces/57/items/${n}`, title, lastModifiedDate: '2026-11-20T10:00:00Z', workflowState: { title: state },
    sections: [{ name: 'Basic', fields: [{ __self__: `/api/v3/workspaces/57/items/${n}/views/1/fields/DESCRIPTION`, title: 'Description', value: title }] }] });
const items = { 1: item(1, 'Hex bolt M8', 'Released'), 2: item(2, 'Gearbox housing', 'Draft'), 3: item(3, 'Ball bearing 6204', 'Released') };

global.fetch = async (url, opts = {}) => {
    const u = String(url), m = opts.method || 'GET';
    const json = (b, status = 200, headers = {}) => new Response(JSON.stringify(b), { status, headers });
    if (/\/workspaces\?/.test(u)) return json({ items: [{ link: '/api/v3/workspaces/57', title: 'Items' }, { link: '/api/v3/workspaces/66', title: 'Suppliers' }] });
    if (/workspaces\/57\/items\?/.test(u)) return json({ items: Object.values(items).map((i) => ({ link: i.__self__, descriptor: i.title })) });
    if (/workspaces\/66\/items\?/.test(u)) return json({ items: [{ link: '/api/v3/workspaces/66/items/9', title: 'Acme Fasteners' }] });
    if (m === 'GET' && /items\/(\d)\/views\/8\/suppliers$/.test(u)) return json({ suppliers: u.includes('/items/3/') ? [{ supplier: { link: '/x' }, quotes: { link: '/q' } }] : [] });
    if (m === 'GET' && /workspaces\/57\/items\/\d$/.test(u)) return json(items[u.slice(-1)]);
    if (m === 'POST') { posts.push({ url: u, body: JSON.parse(opts.body) }); return new Response(null, { status: 201, headers: { location: '/api/v3/workspaces/57/items/1/views/8/suppliers/5' } }); }
    return json({}, 404);
};

test('scan finds workspace by name, reports source counts', async () => {
    const r = await ds.scan({ workspace: 'items' });
    assert.equal(r.workspace.id, '57');
    assert.equal(r.withoutSources, 2);
    assert.equal(r.withSources, 1);
});
test('conditions filter on state, field and date', async () => {
    const r = await ds.scan({ workspace: '57', filter: { state: 'released', fields: [{ field: 'Description', op: 'contains', value: 'bolt' }], modifiedAfter: '2026-11-01' } });
    assert.deepEqual(r.items.map((i) => i.id), ['1']);
    const none = await ds.scan({ workspace: '57', filter: { modifiedBefore: '2026-01-01' } });
    assert.equal(none.matched, 0);
});
const plan = (n) => [{ link: `/api/v3/workspaces/57/items/${n}`, sources: [{ supplier: 'Acme Fasteners', supplierPartNumber: 'AF-1', manufacturer: 'Acme', manufacturerPartNumber: 'M-1', quotes: [{ unitPrice: 0.12 }] }] }];
test('dry run writes nothing', async () => {
    posts.length = 0;
    const r = await ds.apply(plan(1));
    assert.equal(posts.length, 0);
    assert.equal(r.added.length, 1);
});
test('apply adds source and quote; items with sources are skipped', async () => {
    posts.length = 0;
    const r = await ds.apply([...plan(1), ...plan(3)], { dryRun: false });
    assert.equal(r.skipped.length, 1);
    assert.equal(posts.length, 2);
    assert.ok(posts[0].url.endsWith('/items/1/views/8/suppliers'));
    assert.deepEqual(posts[0].body.supplier, { link: '/api/v3/workspaces/66/items/9' });
    assert.ok(posts[1].url.endsWith('/suppliers/5/quotes'));
});
