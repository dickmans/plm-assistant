// Tenant configuration extract: reads the complete configuration of the tenant (read-only) and stores it as a folder
// of small, deterministic JSON files (plus one .js file per script) so extracts can be committed to Git and compared later.
//
//   tenant-extracts/<tenant>/<YYYY-MM-DDTHH-MM-SSZ>/
//     manifest.json  version.json  general-settings.json  menu-categories.json  workspaces.json
//     workspace-relationships.json  computed-fields.json  permissions.json
//     picklists.json  logs/system-log.json  logs/setup-log.json (only entries since the previous extract)
//     users.json  groups.json  roles.json  assignments/{user-groups,group-roles,group-workspaces}.json
//     scripts/index.json  scripts/source/<id>-<name>.js  scripts/usage.json  scripts/dependencies.json
//     workspaces/<id>-<systemName>/{workspace,tabs,sections,fields,grid-fields,bom-views,workflow-states,workflow-transitions,scripts}.json
//
// Volatile data (last login, workflow diagram coordinates, URNs, the extracting user's own permissions) is left out
// on purpose, otherwise every extract would differ from the previous one without a real configuration change.
const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');
const config = require('./config');
const plm    = require('./plm');

const ROOT           = process.env.TENANT_EXTRACT_DIR || path.join(__dirname, '..', 'tenant-extracts');
const FORMAT_VERSION = 1;
const STAMP_RE       = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z(-\d+)?( [\p{L}\p{N}_-]{1,60})?$/u;   // folder name: UTC timestamp, optionally followed by a space and the title slug

// folder-safe form of a user title: words joined by hyphens, letters, digits, hyphen and underscore only
const cleanTitle = (t) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
const titleSlug  = (t) => cleanTitle(t).replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
const LAYOUT_KEYS    = new Set(['urn', 'coordinateX', 'coordinateY', 'width', 'height', 'labelPositionA', 'labelPositionB', 'points']);
const RELATION_VIEWS = [['relationships', 10], ['bom', 200], ['managed-items', 100], ['project', 16]];
const LIMITATIONS    = ['Computed field formula text is not exposed by the REST API: computed fields are listed (formulaField = true) without formula.'];

const tenantRoot = (tenant) => path.join(ROOT, tenant);
const idOf       = (link) => String(link || '').split('/').filter(Boolean).pop();
const slug       = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'unnamed';
const byId       = (a, b) => (Number(a.id) - Number(b.id)) || String(a.id).localeCompare(String(b.id));
const num        = (v) => (/^\d+$/.test(String(v)) ? Number(v) : v);

// ---- helpers --------------------------------------------------------------------------------------------------------

function sortKeys(v) {
    if (Array.isArray(v)) return v.map(sortKeys);
    if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
    return v;
}

// Removes volatile keys, "deleted: false" and turns { link, title } references into { id, title }.
function scrub(v, drop = []) {
    if (Array.isArray(v)) return v.map((x) => scrub(x, drop));
    if (!v || typeof v !== 'object') return v;
    const out = {};
    for (const [k, val] of Object.entries(v)) {
        if (LAYOUT_KEYS.has(k) || drop.includes(k) || (k === 'deleted' && val === false)) continue;
        out[k] = scrub(val, drop);
    }
    const keys = Object.keys(out);
    if (typeof out.link === 'string' && keys.every((k) => ['link', 'title', 'type'].includes(k))) {
        return { id: num(idOf(out.link)), title: out.title };
    }
    return out;
}

async function pool(items, limit, fn) {
    const out = new Array(items.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
    }));
    return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function getRetry(p, opts) {
    for (let attempt = 0; ; attempt++) {
        try { return await plm.get(p, opts); }
        catch (e) {
            const transient = !e.status || e.status === 429 || e.status >= 500;
            if (!transient || attempt >= 3) throw e;
            await sleep(500 * (attempt + 1));
        }
    }
}

// Collection endpoint that may ignore offset (such as /groups): stop as soon as a page brings nothing new.
async function paged(p, key, pageSize = 100) {
    const seen = new Set(), out = [];
    for (let offset = 0, guard = 0; guard < 500; offset += pageSize, guard++) {
        const sep  = p.includes('?') ? '&' : '?';
        const page = await getRetry(`${p}${sep}offset=${offset}&limit=${pageSize}`);
        const rows = (Array.isArray(page) ? page : page?.[key]) || [];
        let added  = 0;
        for (const r of rows) {
            const k = r.__self__ || r.link || r.userId || JSON.stringify(r);
            if (!seen.has(k)) { seen.add(k); out.push(r); added++; }
        }
        if (rows.length < pageSize || added === 0) break;
    }
    return out;
}

function makeCtx() {
    const warnings = [];
    // get(): null on any error; expected statuses (default 404) are silent, everything else becomes a warning in the manifest
    const get = async (step, p, opts = {}, quiet = [404]) => {
        try { return await getRetry(p, opts); }
        catch (e) { if (!quiet.includes(e.status)) warnings.push({ step, path: p, status: e.status || null, message: String(e.message).slice(0, 200) }); return null; }
    };
    const list = async (step, p, key) => {
        try { return await paged(p, key); }
        catch (e) { warnings.push({ step, path: p, status: e.status || null, message: String(e.message).slice(0, 200) }); return []; }
    };
    return { warnings, get, list };
}

const stamp = (d) => d.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/:/g, '-');

// ---- normalizers ----------------------------------------------------------------------------------------------------

const selfId = (v) => idOf(typeof v === 'string' ? v : v?.link);   // __self__ is a string on most endpoints, { link } on BOM view fields
const refId = (v) => (v == null ? null : typeof v === 'string' ? num(idOf(v)) : v.id != null ? num(v.id) : v.link ? num(idOf(v.link)) : null);

function normField(f, section) {
    const o = {
        id: selfId(f.__self__), name: f.name, description: f.description || '',
        type: f.type?.title ?? null, typeId: f.type?.link ? num(idOf(f.type.link)) : null,
        defaultValue: f.defaultValue ?? null, unitOfMeasure: f.unitOfMeasure ?? null,
        fieldLength: f.fieldLength ?? null, fieldPrecision: f.fieldPrecision ?? null, displayLength: f.displayLength ?? null,
        editability: f.editability ?? null, visibility: f.visibility ?? null, derived: Boolean(f.derived),
        picklist: refId(f.picklist), visibleOnPreview: f.visibleOnPreview ?? null, formulaField: Boolean(f.formulaField),
        validators: scrub(f.fieldValidators || f.validators || null), displayOrder: f.displayOrder ?? null
    };
    if (section) { o.section = section.name; o.sectionId = section.id; }
    return o;
}

function normScript(s) {
    return {
        id: num(idOf(s.__self__)), uniqueName: s.uniqueName, displayName: s.displayName || '', scriptType: s.scriptType,
        version: s.version ?? null, dependsOn: (s.dependsOn || []).map((d) => ({ id: num(idOf(d.link)), title: d.title })).sort(byId)
    };
}

// ---- extraction steps -----------------------------------------------------------------------------------------------

async function extractVersion(ctx) {
    try {
        const res = await plm.request('GET', '/version.txt', { raw: true });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const kv = Object.fromEntries((await res.text()).split(/\r?\n/).map((l) => l.split(/=(.*)/s)).filter((p) => p[0] && p[1] !== undefined).map((p) => [p[0].trim(), p[1].trim()]));
        return { release: kv['current-branch'] || null, buildDate: kv['build-date'] || null, sourceRevision: kv['source-rev'] || null };
    } catch (e) {
        ctx.warnings.push({ step: 'version', path: '/version.txt', status: e.status || null, message: String(e.message).slice(0, 200) });
        return { release: null, buildDate: null, sourceRevision: null };
    }
}

async function extractWorkspace(ctx, w) {
    const id = num(idOf(w.link)), base = `/api/v3/workspaces/${id}`, step = `workspace ${id}`;
    const [detail, tabs, sectionList, fields, states, transitions, scripts] = await Promise.all([
        ctx.get(step, base), ctx.get(step + ' tabs', `${base}/tabs`), ctx.get(step + ' sections', `${base}/sections`),
        ctx.get(step + ' fields', `${base}/fields?limit=1000`), ctx.get(step + ' states', `${base}/workflows/1/states`),
        ctx.get(step + ' transitions', `${base}/workflows/1/transitions`), ctx.get(step + ' scripts', `${base}/scripts`)
    ]);
    const d = detail || {};
    const workspace = {
        id, name: d.name || w.title, systemName: d.systemName || w.systemName, description: d.description || '',
        category: w.category ? { name: w.category.name, icon: w.category.icon, displayOrder: w.category.displayOrder ?? null } : (d.category || null),
        typeId: d.type ? num(idOf(d.type)) : null, controlled: Boolean(d.controlled ?? w.controlled), displayOrder: w.displayOrder ?? d.displayOrder ?? null
    };

    // sections (with the ids of their fields in display order) and the field -> section mapping
    const sections = [], fieldSection = new Map();
    const secDetails = await pool(sectionList || [], 4, (s) => ctx.get(step + ' section', s.link));
    (sectionList || []).forEach((s, i) => {
        const sd = secDetails[i] || {}, sid = num(idOf(s.link));
        const fieldIds = (sd.fields || []).map((f) => idOf(f.link));
        fieldIds.forEach((fid) => fieldSection.set(fid, { id: sid, name: s.title }));
        sections.push({ id: sid, name: s.title, type: sd.sectionType || sd.type || null, description: sd.description || '', displayOrder: sd.displayOrder ?? i + 1, collapsed: Boolean(sd.collapsed), fields: fieldIds });
    });
    sections.sort((a, b) => (a.displayOrder - b.displayOrder) || byId(a, b));
    const normFields = ((fields && fields.fields) || []).map((f) => normField(f, fieldSection.get(idOf(f.__self__)))).sort((a, b) => String(a.id).localeCompare(String(b.id)));

    const tabList = (Array.isArray(tabs) ? tabs : []).map((t) => ({ displayOrder: t.displayOrder, key: t.key, name: t.name ?? null, viewId: t.viewId, workspaceTabName: t.workspaceTabName, actionName: t.actionName })).sort((a, b) => a.displayOrder - b.displayOrder);
    const hasView = (v) => tabList.some((t) => t.viewId === v);

    // grid tab columns and BOM views with their columns (both can contain computed fields)
    let gridFields = null;
    if (hasView(13)) {
        const g = await ctx.get(step + ' grid', `${base}/views/13/fields`);
        gridFields = ((g && g.fields) || []).map((f) => normField(f)).sort((a, b) => (a.displayOrder - b.displayOrder) || String(a.id).localeCompare(String(b.id)));
    }
    let bomViews = null;
    if (hasView(5)) {
        const bv = await ctx.get(step + ' bom views', `${base}/views/5`);
        bomViews = (await pool((bv && bv.bomViews) || [], 3, async (v) => {
            const vd = await ctx.get(step + ' bom view', v.link), vf = await ctx.get(step + ' bom view fields', `${v.link}/fields`);
            return {
                id: num(idOf(v.link)), name: vd?.name ?? null, isDefault: Boolean(vd?.isDefault),
                fields: (Array.isArray(vf) ? vf : []).map((f) => normField(f)).sort((a, b) => (a.displayOrder - b.displayOrder) || String(a.id).localeCompare(String(b.id)))
            };
        })).sort(byId);
    }

    // workflow
    const stateList = ((states && states.states) || []).map((s) => ({ id: num(idOf(s.__self__)), name: s.name, customLabel: s.customLabel ?? null, description: s.description || '', hidden: Boolean(s.hidden), locked: Boolean(s.locked), managed: Boolean(s.managed) })).sort(byId);
    const transList = (Array.isArray(transitions) ? transitions : []).map((t) => {
        const o = scrub(t, ['workspace']);
        o.id = num(idOf(t.__self__)); delete o.__self__;
        return o;
    }).sort(byId);

    // scripts attached to the workspace (behavior: on create, on edit, on demand, ...)
    const wsScripts = ((scripts && scripts.scripts) || []).map((s) => ({ ...normScript(s), scriptBehaviorType: s.scriptBehaviorType || null })).sort(byId);

    // relationships to other workspaces
    const relations = [];
    for (const [type, view] of RELATION_VIEWS) {
        const r = await ctx.get(step + ' ' + type, `${base}/views/${view}/related-workspaces`);
        for (const rw of (r && r.workspaces) || []) relations.push({ workspaceId: id, workspaceName: workspace.name, type, relatedWorkspaceId: num(idOf(rw.link)), relatedWorkspaceName: rw.title });
    }

    return { workspace, tabs: tabList, sections, fields: normFields, gridFields, bomViews, states: stateList, transitions: transList, scripts: wsScripts, relations };
}

async function extractScripts(ctx) {
    const list = await ctx.get('scripts', '/api/v3/scripts');
    const all  = ((list && list.scripts) || []).map(normScript).sort(byId);
    const sources = new Map();
    await pool(all, 6, async (s) => {
        const detail = await ctx.get(`script ${s.id}`, `/api/v3/scripts/${s.id}`);
        const code = (detail && typeof detail.code === 'string') ? detail.code.replace(/\r\n/g, '\n') : '';
        s.codeHash = crypto.createHash('sha256').update(code).digest('hex').slice(0, 16);
        s.codeLines = code ? code.split('\n').length : 0;
        s.sourceFile = `source/${s.id}-${slug(s.uniqueName)}.js`;
        sources.set(s.sourceFile, code);
    });
    return { scripts: all, sources };
}

// script usage: workspace scripts and every script referenced by a workflow transition
function buildUsage(wsData, scripts) {
    const byScript = new Map(scripts.map((s) => [s.id, s]));
    const usages = [];
    for (const ws of wsData) {
        for (const s of ws.scripts) usages.push({ scriptId: s.id, scriptName: s.uniqueName, scriptType: s.scriptType, workspaceId: ws.workspace.id, workspaceName: ws.workspace.name, via: 'workspace', detail: s.scriptBehaviorType || 'WORKSPACE_SCRIPT' });
        for (const t of ws.transitions) {
            for (const [k, v] of Object.entries(t)) {
                if (!v || typeof v !== 'object' || Array.isArray(v) || !/script/i.test(k) || v.id == null) continue;
                const s = byScript.get(num(v.id));
                usages.push({ scriptId: num(v.id), scriptName: s?.uniqueName || v.title, scriptType: s?.scriptType || null, workspaceId: ws.workspace.id, workspaceName: ws.workspace.name, via: 'transition', detail: k, transitionId: t.id, transitionName: t.name, fromState: t.fromState?.title ?? null, toState: t.toState?.title ?? null });
            }
        }
    }
    usages.sort((a, b) => (a.scriptId - b.scriptId) || (a.workspaceId - b.workspaceId) || a.via.localeCompare(b.via) || ((a.transitionId || 0) - (b.transitionId || 0)) || String(a.detail).localeCompare(String(b.detail)));
    const used = new Set(usages.map((u) => u.scriptId));
    const dependents = new Set(scripts.flatMap((s) => s.dependsOn.map((d) => d.id)));
    return { usages, unused: scripts.filter((s) => !used.has(s.id) && !dependents.has(s.id)).map((s) => ({ id: s.id, name: s.uniqueName, scriptType: s.scriptType })) };
}

function buildDependencies(scripts) {
    const byScript = new Map(scripts.map((s) => [s.id, s]));
    const edges = [];
    for (const s of scripts) for (const d of s.dependsOn) edges.push({ scriptId: s.id, scriptName: s.uniqueName, dependsOnId: d.id, dependsOnName: byScript.get(d.id)?.uniqueName || d.title });
    edges.sort((a, b) => (a.scriptId - b.scriptId) || (a.dependsOnId - b.dependsOnId));
    return edges;
}

function buildComputed(wsData) {
    const rows = [];
    const add = (ws, view, f, extra = {}) => { if (f.formulaField) rows.push({ workspaceId: ws.workspace.id, workspaceName: ws.workspace.name, view, fieldId: f.id, fieldName: f.name, section: f.section || null, type: f.type, editability: f.editability, formulaAvailable: false, formula: null, ...extra }); };
    for (const ws of wsData) {
        ws.fields.forEach((f) => add(ws, 'details', f));
        (ws.gridFields || []).forEach((f) => add(ws, 'grid', f));
        (ws.bomViews || []).forEach((v) => v.fields.forEach((f) => add(ws, `bom:${v.id}`, f, { bomView: v.name })));
    }
    return rows.sort((a, b) => (a.workspaceId - b.workspaceId) || a.view.localeCompare(b.view) || String(a.fieldId).localeCompare(String(b.fieldId), undefined, { numeric: true }));
}

async function extractAccess(ctx) {
    const userRefs = await ctx.list('users', '/api/v3/users?mappedOnly=false&activeOnly=false', 'users');
    const users = (await pool(userRefs, 6, async (u) => {
        const d = await ctx.get('user', u.link);
        if (!d) return { userId: idOf(u.link), displayName: u.title };
        return {
            userId: d.userId, loginName: d.loginName, displayName: d.displayName, firstName: d.firstName, lastName: d.lastName, email: d.email,
            active: d.active, licenseType: d.licenseType?.title ?? null, title: d.title ?? null, organization: d.organization ?? null,
            tenantAdmin: Boolean(d.tenantAdmin), timezone: d.timezone ?? null, ldapEnabled: Boolean(d.ldapEnabled), twoFactorAuthEnabled: Boolean(d.twoFactorAuthEnabled)
        };
    })).sort((a, b) => String(a.userId).localeCompare(String(b.userId)));

    const groupRows = await ctx.list('groups', '/api/v3/groups', 'groups');
    const groups = groupRows.map((g) => ({ id: num(idOf(g.__self__)), shortName: g.shortName, longName: g.longName || '', minUserCount: g.minUserCount ?? 0, exclusiveGroup: Boolean(g.exclusiveGroup), restrictIp: Boolean(g.restrictIp), isSystemManaged: Boolean(g.isSystemManaged), invariantName: g.invariantName ?? null })).sort(byId);

    const roleRows = await ctx.list('roles', '/api/v3/roles', 'items');
    const roles = roleRows.map((r) => ({
        id: num(idOf(r.__self__)), shortName: r.shortName, longName: r.longName || '', isSystemManaged: Boolean(r.isSystemManaged),
        workspaceId: r.workspaceUrn ? num(String(r.workspaceUrn).split('.').pop()) : null,
        permissions: (r.permissions || []).map((p) => p.name || p.title).sort()
    })).sort(byId);
    const roleName = new Map(roles.map((r) => [r.id, r.shortName]));

    const permList = await ctx.get('permissions', '/api/v3/permissions');
    const permissions = ((permList && permList.permissions) || []).map((p) => ({ id: num(idOf(p.link)), name: p.name, title: p.title, longName: p.longName, type: p.type, groupName: p.groupName })).sort(byId);

    const userGroups = [], groupRoles = [], groupWorkspaces = [];
    await pool(groups, 4, async (g) => {
        const [gu, gr, gw] = await Promise.all([
            ctx.list(`group ${g.id} users`, `/api/v3/groups/${g.id}/users`, 'items'),
            ctx.list(`group ${g.id} roles`, `/api/v3/groups/${g.id}/roles`, 'items'),
            ctx.list(`group ${g.id} workspaces`, `/api/v3/groups/${g.id}/workspaces`, 'items')
        ]);
        for (const u of gu) userGroups.push({ userId: u.userId, groupId: g.id, groupName: g.shortName });
        for (const r of gr) { const rid = num(idOf(r.__self__)); groupRoles.push({ groupId: g.id, groupName: g.shortName, roleId: rid, roleName: roleName.get(rid) || r.shortName, workspaceId: r.workspaceUrn ? num(String(r.workspaceUrn).split('.').pop()) : null }); }
        for (const w of gw) groupWorkspaces.push({ groupId: g.id, groupName: g.shortName, workspaceId: num(idOf(w.link)), workspaceName: w.title, permissions: [...(w.permissions || [])].sort() });
    });
    userGroups.sort((a, b) => String(a.userId).localeCompare(String(b.userId)) || (a.groupId - b.groupId));
    groupRoles.sort((a, b) => (a.groupId - b.groupId) || (a.roleId - b.roleId));
    groupWorkspaces.sort((a, b) => (a.groupId - b.groupId) || (a.workspaceId - b.workspaceId));
    return { users, groups, roles, permissions, userGroups, groupRoles, groupWorkspaces };
}

// Picklists: custom picklists with their values; workspace-based picklists ("[WS] ...") only as definition because their values are items
async function extractPicklists(ctx) {
    const l = await ctx.get('picklists', '/api/rest/v1/setups/picklists');
    const rows = (l && l.list && l.list.picklist) || [];
    const out = await pool(rows, 6, async (p) => {
        const o = { id: p.id, name: p.name, workspaceId: p.workspaceId ?? null, values: null };
        if (p.workspaceId == null) {
            const d = await ctx.get(`picklist ${p.id}`, `/api/rest/v1/setups/picklists/${encodeURIComponent(p.id)}`);
            o.values = ((d && d.picklist && d.picklist.values) || []).map((v) => ({ id: String(v.id), label: v.label }));
        }
        return o;
    });
    return out.sort((a, b) => String(a.id).localeCompare(String(b.id)));
}

// Logs: newest first from the API; only entries newer than `since` (newest timestamp of the previous extract) are kept
const toUtc  = (t) => { const d = new Date(t); return Number.isNaN(d.getTime()) ? t : d.toISOString(); };
const clip   = (v) => (typeof v === 'string' && v.length > 500 ? v.slice(0, 500) + '…' : v);
const userOf = (u) => (u ? { id: idOf(u.link), name: u.title } : null);
function normSystemLog(e) {
    return {
        timestamp: toUtc(e.timestamp), action: e.action ?? null, description: e.description ?? '', invoker: e.actionInvoker ?? null, user: userOf(e.user),
        item: e.item ? { workspaceId: num(String(e.item.link || '').split('/')[4]), itemId: num(idOf(e.item.link)), title: e.item.title } : null,
        details: (e.details || []).map((d) => ({ field: d.fieldName, oldValue: clip(d.oldValue), newValue: clip(d.newValue) }))
    };
}
function normSetupLog(e) {
    return { timestamp: toUtc(e.timestamp), action: e.action ?? null, area: e.sectionOrWorkspace ?? null, user: userOf(e.user), details: (e.details || []).map((d) => ({ description: clip(d.description), heading: Boolean(d.heading) })) };
}
async function extractLog(ctx, tenant, kind, norm, since, maxEntries = 100000) {
    const pageSize = 250, out = [];
    let newest = since || null;
    for (let offset = 0; offset < maxEntries; offset += pageSize) {
        const page = await ctx.get(`${kind}`, `/api/v3/tenants/${tenant.toUpperCase()}/${kind}?limit=${pageSize}&offset=${offset}`);
        const rows = (page && page.items) || [];
        let reachedOld = false;
        for (const r of rows) {
            const e = norm(r);
            if (since && e.timestamp <= since) { reachedOld = true; continue; }
            out.push(e);
            if (!newest || e.timestamp > newest) newest = e.timestamp;
        }
        if (reachedOld || rows.length < pageSize) break;
        if (offset + pageSize >= maxEntries) ctx.warnings.push({ step: kind, path: kind, status: null, message: `stopped after ${maxEntries} entries` });
    }
    out.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    return { entries: out, newest, since: since || null };
}

// ---- storage --------------------------------------------------------------------------------------------------------

function writeJson(dir, rel, data) {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(sortKeys(data), null, 2) + '\n');
}

function listExtracts(tenant) {
    const root = tenantRoot(tenant || config.load().tenant);
    if (!fs.existsSync(root)) return [];
    return fs.readdirSync(root).filter((n) => STAMP_RE.test(n) && fs.existsSync(path.join(root, n, 'manifest.json'))).sort().map((n) => {
        const m = JSON.parse(fs.readFileSync(path.join(root, n, 'manifest.json'), 'utf8'));
        return { timestamp: n, title: m.title || null, dir: path.join(root, n), extractedAt: m.extractedAt, tenantVersion: m.tenantVersion?.release ?? null, counts: m.counts, warnings: (m.warnings || []).length };
    });
}

let running = false;
// opts.title: optional name of the extract, appended to the folder name after the timestamp and shown in the explorer
async function run(opts = {}) {
    const cfg = config.load();
    if (!cfg.ready) throw Object.assign(new Error('Tenant and Client ID are not configured'), { status: 400 });
    if (running) throw Object.assign(new Error('An extract is already running'), { status: 409 });
    running = true;
    const t0 = Date.now();
    try {
        const ctx = makeCtx(), log = (m) => console.log(`[tenant-extract] ${m}`);
        const previous = listExtracts(cfg.tenant).pop() || null;
        const now = new Date();
        const title = cleanTitle(opts.title), tslug = titleSlug(title), suffix = tslug ? ' ' + tslug : '';
        let name = stamp(now) + suffix;
        const root = tenantRoot(cfg.tenant);
        for (let n = 1; fs.existsSync(path.join(root, name)); n++) name = `${stamp(now)}-${n}${suffix}`;
        const tmp = path.join(root, name + '.partial'), final = path.join(root, name);
        fs.rmSync(tmp, { recursive: true, force: true });
        fs.mkdirSync(tmp, { recursive: true });

        log('version and general settings');
        const version  = await extractVersion(ctx);
        const settings = await ctx.list('general settings', `/api/v3/tenants/${cfg.tenant.toUpperCase()}/general-settings`, 'items');

        log('workspaces');
        const wsList = await ctx.list('workspaces', '/api/v3/workspaces', 'items');
        let done = 0;
        const wsData = await pool(wsList, 4, async (w) => { const r = await extractWorkspace(ctx, w); if (++done % 10 === 0) log(`workspaces ${done}/${wsList.length}`); return r; });
        wsData.sort((a, b) => a.workspace.id - b.workspace.id);

        log('scripts');
        const { scripts, sources } = await extractScripts(ctx);
        log('users, groups, roles');
        const access = await extractAccess(ctx);
        log('picklists');
        const picklists = await extractPicklists(ctx);
        log('logs');
        const prevLogs = previous ? (JSON.parse(fs.readFileSync(path.join(previous.dir, 'manifest.json'), 'utf8')).logs || {}) : {};
        const sysLog   = await extractLog(ctx, cfg.tenant, 'system-logs', normSystemLog, prevLogs.system?.newest);
        const setupLog = await extractLog(ctx, cfg.tenant, 'setup-logs', normSetupLog, prevLogs.setup?.newest);

        // menu categories derived from the workspaces
        const cats = new Map();
        for (const ws of wsData) {
            const c = ws.workspace.category; if (!c) continue;
            if (!cats.has(c.name)) cats.set(c.name, { name: c.name, icon: c.icon, displayOrder: c.displayOrder, workspaces: [] });
            cats.get(c.name).workspaces.push({ id: ws.workspace.id, name: ws.workspace.name, displayOrder: ws.workspace.displayOrder });
        }
        const categories = [...cats.values()].sort((a, b) => (a.displayOrder - b.displayOrder) || a.name.localeCompare(b.name));
        categories.forEach((c) => c.workspaces.sort((a, b) => (a.displayOrder - b.displayOrder) || (a.id - b.id)));

        const usage = buildUsage(wsData, scripts), deps = buildDependencies(scripts), computed = buildComputed(wsData);
        const relations = wsData.flatMap((w) => w.relations).sort((a, b) => (a.workspaceId - b.workspaceId) || a.type.localeCompare(b.type) || (a.relatedWorkspaceId - b.relatedWorkspaceId));

        log('writing files');
        writeJson(tmp, 'version.json', version);
        writeJson(tmp, 'general-settings.json', settings.map((s) => scrub(s, ['__self__'])).sort((a, b) => String(a.type).localeCompare(String(b.type))));
        writeJson(tmp, 'menu-categories.json', categories);
        writeJson(tmp, 'workspaces.json', wsData.map((w) => w.workspace));
        writeJson(tmp, 'workspace-relationships.json', relations);
        writeJson(tmp, 'computed-fields.json', computed);
        writeJson(tmp, 'permissions.json', access.permissions);
        writeJson(tmp, 'picklists.json', picklists);
        writeJson(tmp, 'logs/system-log.json', sysLog.entries);
        writeJson(tmp, 'logs/setup-log.json', setupLog.entries);
        writeJson(tmp, 'users.json', access.users);
        writeJson(tmp, 'groups.json', access.groups);
        writeJson(tmp, 'roles.json', access.roles);
        writeJson(tmp, 'assignments/user-groups.json', access.userGroups);
        writeJson(tmp, 'assignments/group-roles.json', access.groupRoles);
        writeJson(tmp, 'assignments/group-workspaces.json', access.groupWorkspaces);
        writeJson(tmp, 'scripts/index.json', scripts);
        writeJson(tmp, 'scripts/usage.json', usage);
        writeJson(tmp, 'scripts/dependencies.json', deps);
        for (const [rel, code] of sources) { fs.mkdirSync(path.join(tmp, 'scripts', path.dirname(rel)), { recursive: true }); fs.writeFileSync(path.join(tmp, 'scripts', rel), code + '\n'); }
        for (const ws of wsData) {
            const dir = `workspaces/${ws.workspace.id}-${slug(ws.workspace.systemName || ws.workspace.name)}`;
            writeJson(tmp, `${dir}/workspace.json`, ws.workspace);
            writeJson(tmp, `${dir}/tabs.json`, ws.tabs);
            writeJson(tmp, `${dir}/sections.json`, ws.sections);
            writeJson(tmp, `${dir}/fields.json`, ws.fields);
            if (ws.gridFields) writeJson(tmp, `${dir}/grid-fields.json`, ws.gridFields);
            if (ws.bomViews) writeJson(tmp, `${dir}/bom-views.json`, ws.bomViews);
            writeJson(tmp, `${dir}/workflow-states.json`, ws.states);
            writeJson(tmp, `${dir}/workflow-transitions.json`, ws.transitions);
            writeJson(tmp, `${dir}/scripts.json`, ws.scripts);
        }

        const counts = {
            workspaces: wsData.length, tabs: wsData.reduce((n, w) => n + w.tabs.length, 0), fields: wsData.reduce((n, w) => n + w.fields.length, 0),
            computedFields: computed.length, workflowStates: wsData.reduce((n, w) => n + w.states.length, 0), workflowTransitions: wsData.reduce((n, w) => n + w.transitions.length, 0),
            scripts: scripts.length, libraryScripts: scripts.filter((s) => s.scriptType === 'LIBRARY').length, scriptUsages: usage.usages.length, scriptDependencies: deps.length, unusedScripts: usage.unused.length,
            users: access.users.length, groups: access.groups.length, roles: access.roles.length, permissions: access.permissions.length,
            userGroupAssignments: access.userGroups.length, groupRoleAssignments: access.groupRoles.length, groupWorkspaceAssignments: access.groupWorkspaces.length,
            picklists: picklists.length, systemLogEntries: sysLog.entries.length, setupLogEntries: setupLog.entries.length, menuCategories: categories.length, workspaceRelationships: relations.length, generalSettings: settings.length
        };
        const manifest = { formatVersion: FORMAT_VERSION, tenant: cfg.tenant, ...(tslug ? { title } : {}), extractedAt: now.toISOString(), durationSeconds: Math.round((Date.now() - t0) / 1000), tenantVersion: version, counts, limitations: LIMITATIONS, logs: { system: { since: sysLog.since, newest: sysLog.newest, count: sysLog.entries.length }, setup: { since: setupLog.since, newest: setupLog.newest, count: setupLog.entries.length } }, warnings: ctx.warnings };
        writeJson(tmp, 'manifest.json', manifest);
        fs.renameSync(tmp, final);
        log(`done: ${final} (${ctx.warnings.length} warnings)`);
        return { timestamp: name, title: tslug ? title : null, dir: final, extractedAt: manifest.extractedAt, tenantVersion: version, counts, warnings: ctx.warnings, limitations: LIMITATIONS, previous: previous && { timestamp: previous.timestamp, extractedAt: previous.extractedAt } };
    } finally { running = false; }
}

module.exports = { run, listExtracts, tenantRoot, ROOT, STAMP_RE, titleSlug };
