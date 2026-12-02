// demo-data-sources utility: gives purchased items (decided by the skill, not by this code) demo sources in the
// Sourcing tab (API: {item}/views/8/suppliers, quotes below each supplier source).
//  - scan():  read all items of a workspace, apply optional conditions, report characteristics and whether the item
//             already has sources. Read only.
//  - apply(): for items WITHOUT sources, add suppliers (found or created in the Suppliers workspace), the sourced
//             part numbers and quotes. Dry run by default.
const plm = require('./plm');
const ppm = require('./ppm');

const SOURCING_VIEW = '/views/8/suppliers';
const SUPPLIER_WS   = /^suppliers?$/i;

/* ---------- helpers ---------- */

async function mapLimit(list, limit, fn) {
    const out = new Array(list.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(limit, list.length) }, async () => {
        while (next < list.length) { const i = next++; out[i] = await fn(list[i], i); }
    }));
    return out;
}

const display = (v) => {
    if (v == null) return '';
    if (Array.isArray(v)) return v.map(display).filter(Boolean).join(', ');
    if (typeof v === 'object') return v.title ?? v.name ?? v.displayName ?? v.link ?? '';
    return String(v);
};

async function resolveWorkspace(ref) {
    const all = await plm.listAll('/api/v3/workspaces');
    const rows = all.map((w) => ({ id: plm.idOf(w.link || w.__self__), title: String(w.title || w.name || '').trim() }));
    const key = String(ref ?? '').trim();
    const hit = rows.find((w) => w.id === key) || rows.find((w) => w.title.toLowerCase() === key.toLowerCase())
             || rows.find((w) => w.title.toLowerCase().includes(key.toLowerCase()));
    if (!hit) throw Object.assign(new Error(`Workspace "${ref}" not found`), { status: 404 });
    return hit;
}

// Flatten an item detail into { fieldId: { name, section, value } } plus metadata.
function flatten(detail) {
    const fields = {};
    for (const s of detail.sections || []) for (const f of s.fields || []) {
        const id = plm.idOf(f.__self__ || f.link || f.urn);
        const value = display(f.value);
        if (id && value !== '') fields[id] = { name: f.title || f.name || id, section: s.name, value };
    }
    const lastModified = detail.lastModifiedDate || detail.lastModified || detail.lastModifiedOn || null;
    const state = display(detail.workflowState || detail.currentState || detail.state || detail.lifecycle || detail.status);
    return { fields, lastModified, state };
}

/* ---------- conditions ---------- */

/**
 * filter = { titleContains, modifiedAfter, modifiedBefore, state, fields:[{field, op, value}] }
 *   dates: ISO yyyy-mm-dd; state: substring of the workflow state; field: id or name;
 *   op: eq (default) | ne | contains | empty | notEmpty
 */
function matches(rec, filter = {}) {
    const f = filter || {};
    if (f.titleContains && !rec.title.toLowerCase().includes(String(f.titleContains).toLowerCase())) return false;
    if (f.state && !String(rec.state).toLowerCase().includes(String(f.state).toLowerCase())) return false;
    if (f.modifiedAfter || f.modifiedBefore) {
        const t = rec.lastModified ? Date.parse(rec.lastModified) : NaN;
        if (Number.isNaN(t)) return false;
        if (f.modifiedAfter && t < Date.parse(f.modifiedAfter)) return false;
        if (f.modifiedBefore && t > Date.parse(f.modifiedBefore) + 86399999) return false;
    }
    for (const c of f.fields || []) {
        const key = String(c.field || '').toLowerCase();
        const hit = Object.entries(rec.fields).find(([id, x]) => id.toLowerCase() === key || String(x.name).toLowerCase() === key);
        const val = hit ? String(hit[1].value) : '';
        const want = String(c.value ?? '');
        switch (c.op || 'eq') {
            case 'eq':       if (val.toLowerCase() !== want.toLowerCase()) return false; break;
            case 'ne':       if (val.toLowerCase() === want.toLowerCase()) return false; break;
            case 'contains': if (!val.toLowerCase().includes(want.toLowerCase())) return false; break;
            case 'empty':    if (val !== '') return false; break;
            case 'notEmpty': if (val === '') return false; break;
            default: throw new Error(`Unknown condition operator "${c.op}"`);
        }
    }
    return true;
}

/* ---------- sourcing ---------- */

async function getSources(itemLink) {
    const res = await plm.get(itemLink + SOURCING_VIEW);
    return res?.suppliers || [];
}

/**
 * Read all items of a workspace. Returns every item that matches the condition with its characteristics and
 * source count, so the skill can classify purchased items. options: { workspace, filter, limit }
 */
async function scan({ workspace = '57', filter, limit } = {}) {
    const ws = await resolveWorkspace(workspace);
    const items = await plm.listAll(`/api/v3/workspaces/${ws.id}/items`);
    const report = { workspace: ws, total: items.length, matched: 0, withSources: 0, withoutSources: 0, items: [], errors: [], sourcingExample: null };
    const list = limit ? items.slice(0, limit) : items;

    await mapLimit(list, 5, async (it) => {
        const link = it.link || it.__self__;
        try {
            const detail = await plm.get(link);
            const flat = flatten(detail);
            const rec = { link, id: plm.idOf(link), title: it.descriptor || it.title || detail.title || link, ...flat };
            if (!matches(rec, filter)) return;
            report.matched++;
            const sources = await getSources(link);
            rec.sourceCount = sources.length;
            if (sources.length) {
                report.withSources++;
                if (!report.sourcingExample) report.sourcingExample = { item: rec.title, suppliers: sources.slice(0, 1) };
            } else report.withoutSources++;
            report.items.push(rec);
        } catch (e) {
            report.errors.push({ item: it.descriptor || link, error: e.message.slice(0, 200) });
        }
    });
    report.items.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
    return report;
}

/* ---------- suppliers ---------- */

const bare = (name) => String(name || '').trim().toLowerCase().replace(/^[a-z0-9_]+-\d+\s+-\s+/, '');

async function loadSuppliers() {
    const all = await plm.listAll('/api/v3/workspaces');
    const w = all.find((x) => SUPPLIER_WS.test(String(x.title || x.name || '').trim()));
    if (!w) throw new Error('No workspace named "Suppliers" found');
    const id = plm.idOf(w.link || w.__self__);
    const items = await plm.listAll(`/api/v3/workspaces/${id}/items`);
    const map = new Map();
    for (const it of items) {
        const link = it.link || it.__self__;
        const name = it.title || it.descriptor;
        if (name && link) { map.set(String(name).trim().toLowerCase(), link); map.set(bare(name), link); }
    }
    return { id, map };
}

async function createSupplier(wsId, name, extra = {}) {
    const d = await ppm.describeWorkspace(wsId);
    const find = (re) => d.fields.find((f) => re.test(f.id) || re.test(f.name || ''));
    const titleField = (find(/^(TITLE|NAME|SUPPLIER_?NAME)$/i) || find(/\b(title|name)\b/i) || {}).id;
    if (!titleField) throw new Error('Cannot find the name field of the Suppliers workspace');
    const values = { [titleField]: name };
    const web = find(/^(WEBSITE|WEB_?SITE|URL|WEB_?ADDRESS)$/i) || find(/website|url/i);
    if (web && extra.website) values[web.id] = extra.website;
    const bySection = new Map();
    for (const f of d.fields) {
        if (!(f.id in values) || !f.section) continue;
        const link = `/api/v3/workspaces/${wsId}/sections/${f.section.id}`;
        if (!bySection.has(link)) bySection.set(link, { link, fields: [] });
        bySection.get(link).fields.push({ __self__: `/api/v3/workspaces/${wsId}/views/1/fields/${f.id}`, value: values[f.id] });
    }
    const res = await plm.request('POST', `/api/v3/workspaces/${wsId}/items`, { body: { sections: [...bySection.values()] } });
    const loc = res.headers.get('location') || '';
    return loc.slice(loc.indexOf('/api/v3/'));
}

/* ---------- apply ---------- */

/**
 * plan = [{ link, sources: [{ supplier, website?, supplierPartNumber, manufacturer, manufacturerPartNumber,
 *                             quotes: [{ ...quote fields as the tenant expects, e.g. unitPrice, leadTime, quantity }] }] }]
 * options: { dryRun = true, limit }   limit = only the first n plan entries (pilot run)
 */
async function apply(plan, { dryRun = true, limit } = {}) {
    const report = { dryRun, added: [], skipped: [], suppliersCreated: [], warnings: [], errors: [] };
    const suppliers = await loadSuppliers();
    const entries = limit ? plan.slice(0, limit) : plan;

    for (const entry of entries) {
        const link = entry.link;
        try {
            if (!link || !Array.isArray(entry.sources) || !entry.sources.length) throw new Error('plan entry needs link and sources');
            const existing = await getSources(link);
            if (existing.length) { report.skipped.push({ link, reason: `already has ${existing.length} source(s)` }); continue; }

            const done = [];
            for (const src of entry.sources) {
                const key = bare(src.supplier);
                if (!key) throw new Error('source without supplier name');
                let supplierLink = suppliers.map.get(key);
                if (!supplierLink) {
                    if (dryRun) supplierLink = `(dry-run) new supplier: ${src.supplier}`;
                    else supplierLink = await createSupplier(suppliers.id, src.supplier, { website: src.website });
                    suppliers.map.set(key, supplierLink);
                    report.suppliersCreated.push({ name: src.supplier, link: supplierLink, dryRun });
                }
                const label = `${src.supplier} / ${src.supplierPartNumber || '-'}`;
                if (dryRun) { done.push({ source: label, quotes: (src.quotes || []).length }); continue; }

                const res = await plm.request('POST', link + SOURCING_VIEW, { body: {
                    supplier              : { link: supplierLink },
                    supplierPartNumber    : src.supplierPartNumber || '',
                    manufacturer          : src.manufacturer || '',
                    manufacturerPartNumber: src.manufacturerPartNumber || ''
                } });
                let sourceLink = (res.headers.get('location') || '');
                sourceLink = sourceLink.includes('/api/v3/') ? sourceLink.slice(sourceLink.indexOf('/api/v3/')) : null;
                if (!sourceLink) {   // no Location header: find the source we just created
                    const now = await getSources(link);
                    const mine = now.find((s) => (s.supplier?.link || '') === supplierLink && s.supplierPartNumber === (src.supplierPartNumber || ''));
                    sourceLink = mine?.quotes?.link ? mine.quotes.link.replace(/\/quotes$/, '') : null;
                }
                let quotes = 0;
                for (const q of src.quotes || []) {
                    if (!sourceLink) { report.warnings.push(`${label}: source created but its link was not returned, quotes skipped`); break; }
                    // the tenant rejects a quote without comments ("'comments' must not be null")
                    await plm.request('POST', `${sourceLink}/quotes`, { body: { comments: '', ...q } });
                    quotes++;
                }
                done.push({ source: label, quotes });
            }
            report.added.push({ link, title: entry.title, sources: done });
        } catch (e) {
            const d = e.details;
            const why = Array.isArray(d) ? d.map((x) => x.message).join('; ') : (d && d.message) || '';
            report.errors.push({ link, title: entry.title, error: `${e.message.slice(0, 160)} ${why}`.trim().slice(0, 300) });
        }
    }
    return report;
}

module.exports = { scan, apply, matches, flatten, resolveWorkspace, getSources, loadSuppliers, createSupplier };
