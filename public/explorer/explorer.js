// Tenant explorer: interactive view of stored tenant configuration extracts. Plain JavaScript, no libraries, works offline.
'use strict';

// ---- helpers ---------------------------------------------------------------------------------------------------------
// append() that accepts arrays and ignores null / false, so views can pass lists of elements directly
const nativeAppend = Element.prototype.append;
Element.prototype.append = function (...kids) { return nativeAppend.apply(this, kids.flat(9).filter((k) => k != null && k !== false)); };
const h = (tag, attrs, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
        if (v == null || v === false) continue;
        if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat(9)) { if (c == null || c === false) continue; e.append(c.nodeType ? c : document.createTextNode(String(c))); }
    return e;
};
const NS = 'http://www.w3.org/2000/svg';
const sv = (tag, attrs, ...kids) => {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) { if (v == null || v === false) continue; if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v); }
    for (const c of kids.flat(9)) { if (c == null) continue; e.append(c.nodeType ? c : document.createTextNode(String(c))); }
    return e;
};
const api = async (p) => { const r = await fetch(p); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText); return r.headers.get('content-type')?.includes('json') ? r.json() : r.text(); };
const cmp = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), undefined, { numeric: true, sensitivity: 'base' });
const fmtTime = (t) => (t ? t.replace('T', ' ').replace(/\.\d+Z$/, 'Z').replace(/Z$/, ' UTC') : '');
const stampLabel = (e) => `${e.timestamp.replace('T', ' ').replace(/-(\d\d)-(\d\d)Z/, ':$1:$2Z')}${e.tenantVersion ? '  (' + e.tenantVersion + ')' : ''}`;
const clear = (e) => { while (e.firstChild) e.removeChild(e.firstChild); return e; };
const fmtVal = (v) => (v === null || v === undefined || v === '' ? h('span', { class: 'muted' }, 'empty') : typeof v === 'object' ? JSON.stringify(v) : String(v));
const plain = (v) => (v === null || v === undefined || v === '' ? 'empty' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const kv = (...cells) => h('div', { class: 'kv' }, cells.flat().map((x) => h('div', null, x)));
const PALETTE = (i) => `var(--cat-${i % 12})`;

// ---- state -----------------------------------------------------------------------------------------------------------
const S = { extracts: [], cur: null, base: null, model: null, logs: null, report: null, nav: { view: 'overview' } };
const VIEWS = [['overview', 'Overview'], ['workspaces', 'Workspaces'], ['graph', 'Relationships'], ['workflow', 'Workflows'], ['scripts', 'Scripts'], ['access', 'Access'], ['picklists', 'Picklists'], ['timeline', 'Timeline'], ['changes', 'Changes']];

function readHash() { S.nav = { view: 'overview', ...Object.fromEntries(new URLSearchParams(location.hash.slice(1))) }; }
function go(patch) { const n = { ...S.nav, ...patch }; for (const k of Object.keys(n)) if (n[k] == null) delete n[k]; location.hash = new URLSearchParams(n).toString(); }
function setParams(extract, compare) { const q = new URLSearchParams(); q.set('extract', extract); if (compare) q.set('compare', compare); history.replaceState(null, '', `?${q}${location.hash}`); }

// ---- change index (compare mode) -------------------------------------------------------------------------------------
const CH = {
    idx: {},
    build(report) { this.idx = {}; for (const a of report?.areas || []) this.idx[a.key] = new Map(a.changes.map((c) => [String(c.key), c])); },
    get(area, key) { return this.idx[area]?.get(String(key)); },
    kind(area, key) { return this.get(area, key)?.kind; },
    // changes of an area whose key starts with a prefix (e.g. everything of one workspace)
    prefix(area, prefix) { return [...(this.idx[area]?.values() || [])].filter((c) => String(c.key).startsWith(prefix)); },
    wsCount(id) { let n = this.get('workspaces', id) ? 1 : 0; for (const a of ['tabs', 'sections', 'fields', 'computed', 'states', 'transitions']) n += this.prefix(a, id + '/').length; n += this.prefix('relationships', id + '|').length; return n; },
    removed(area, prefix) { return this.prefix(area, prefix).filter((c) => c.kind === 'removed'); }
};
const badge = (kind, n) => h('span', { class: 'badge ' + kind, title: kind }, n ?? { added: '+', changed: '~', removed: '−' }[kind]);

// ---- model lookups ---------------------------------------------------------------------------------------------------
const M = {
    ws: (id) => S.model.workspaces.find((w) => String(w.id) === String(id)),
    script: (id) => S.model.scripts.find((s) => String(s.id) === String(id)),
    group: (id) => S.model.groups.find((g) => String(g.id) === String(id)),
    role: (id) => S.model.roles.find((r) => String(r.id) === String(id)),
    wsName: (id) => S.model.workspaces.find((w) => String(w.id) === String(id))?.name ?? `#${id}`
};
const wsLink = (id, label) => h('span', { class: 'chip link', onclick: () => go({ view: 'workspaces', ws: id, sub: null }) }, label ?? M.wsName(id));
const scriptLink = (id, label) => h('span', { class: 'chip link', onclick: () => go({ view: 'scripts', script: id }) }, label ?? M.script(id)?.uniqueName ?? `#${id}`);

function listPane(items, { selected, onSelect, search, group, render, placeholder = 'Search' }) {
    const side = h('div', { class: 'side' });
    const box = h('input', { type: 'search', placeholder, value: search?.value || '' });
    const list = h('div');
    const draw = () => {
        clear(list);
        const q = box.value.toLowerCase(); let last = null;
        for (const it of items.filter((i) => !q || render(i).text.toLowerCase().includes(q))) {
            const g = group?.(it);
            if (g !== undefined && g !== last) { list.append(h('div', { class: 'group' }, g)); last = g; }
            const r = render(it);
            list.append(h('div', { class: 'item' + (String(selected) === String(r.id) ? ' on' : ''), onclick: () => onSelect(r.id) }, h('span', { class: 'grow', title: r.text }, r.label || r.text), r.extra));
        }
    };
    box.addEventListener('input', draw); draw();
    side.append(box, list);
    return side;
}

// ---- overview --------------------------------------------------------------------------------------------------------
function viewOverview() {
    const m = S.model, c = m.manifest.counts || {};
    const tile = (n, l, nav) => h('div', { class: 'tile', style: nav ? 'cursor:pointer' : null, onclick: nav ? () => go(nav) : null }, h('div', { class: 'n' }, n ?? 0), h('div', { class: 'muted' }, l));
    const root = h('div', { class: 'body' });
    root.append(h('h2', null, `Extract ${fmtTime(m.manifest.extractedAt)}`), h('div', { class: 'muted' }, `Tenant software version ${m.version.release || 'unknown'}, build ${m.version.buildDate || '?'}`));
    if (S.report) {
        const t = S.report.totals;
        root.append(h('h3', null, `Changes compared with ${S.report.from.timestamp}`), h('div', { class: 'tiles' },
            h('div', { class: 'tile added', style: 'cursor:pointer', onclick: () => go({ view: 'changes' }) }, h('div', { class: 'n' }, `+ ${t.added}`), 'Added'),
            h('div', { class: 'tile changed', style: 'cursor:pointer', onclick: () => go({ view: 'changes' }) }, h('div', { class: 'n' }, `~ ${t.changed}`), 'Changed'),
            h('div', { class: 'tile removed', style: 'cursor:pointer', onclick: () => go({ view: 'changes' }) }, h('div', { class: 'n' }, `− ${t.removed}`), 'Removed')));
    }
    root.append(h('h3', null, 'Contents'), h('div', { class: 'tiles' },
        tile(c.workspaces, 'Workspaces', { view: 'workspaces' }), tile(c.fields, 'Fields', { view: 'workspaces' }), tile(c.computedFields, 'Computed fields', { view: 'workspaces', sub: 'fields' }),
        tile(c.workflowStates, 'Workflow states', { view: 'workflow' }), tile(c.workflowTransitions, 'Workflow transitions', { view: 'workflow' }),
        tile(c.scripts, 'Scripts', { view: 'scripts' }), tile(c.libraryScripts, 'Library scripts', { view: 'scripts', type: 'LIBRARY' }), tile(c.picklists, 'Picklists', { view: 'picklists' }),
        tile(c.users, 'Users', { view: 'access', sub: 'users' }), tile(c.groups, 'Groups', { view: 'access', sub: 'groups' }), tile(c.roles, 'Roles', { view: 'access', sub: 'roles' }), tile(c.workspaceRelationships, 'Relationships', { view: 'graph' })));
    root.append(h('h3', null, 'Main menu'));
    for (const cat of m.categories) root.append(h('div', null, h('strong', null, cat.name), ' ', cat.workspaces.map((w) => wsLink(w.id, w.name))));
    root.append(h('h3', null, 'General settings'), kv(m.settings.flatMap((s) => [s.type, Object.entries(s).filter(([k]) => k !== 'type').map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ')])));
    if ((m.manifest.warnings || []).length) root.append(h('h3', null, 'Extraction warnings'), h('ul', null, m.manifest.warnings.map((w) => h('li', null, `${w.step}: ${w.message}`))));
    if ((m.manifest.limitations || []).length) root.append(h('p', { class: 'muted' }, 'Limitations: ' + m.manifest.limitations.join(' ')));
    return root;
}

// ---- workspaces ------------------------------------------------------------------------------------------------------
function viewWorkspaces() {
    const m = S.model, sel = S.nav.ws || m.workspaces[0]?.id, root = h('div', { class: 'split' });
    const cats = new Map(m.categories.map((c, i) => [c.name, i]));
    const items = [...m.workspaces].sort((a, b) => ((cats.get(a.category?.name) ?? 99) - (cats.get(b.category?.name) ?? 99)) || cmp(a.name, b.name));
    root.append(listPane(items, {
        selected: sel, onSelect: (id) => go({ ws: id, sub: null }), group: (w) => w.category?.name || 'No category', placeholder: 'Search workspaces',
        render: (w) => ({ id: w.id, text: `${w.name} ${w.systemName}`, label: w.name, extra: S.report && CH.wsCount(w.id) ? badge('changed', CH.wsCount(w.id)) : null })
    }));
    const w = M.ws(sel), body = h('div', { class: 'body' });
    if (!w) { body.append(h('p', { class: 'muted' }, 'No workspace selected')); root.append(body); return root; }
    const sub = S.nav.sub || 'fields';
    const nf = w.fields.length, nc = w.fields.filter((f) => f.formulaField).length;
    body.append(h('h2', null, w.name, ' ', S.report && CH.get('workspaces', w.id) ? badge(CH.kind('workspaces', w.id)) : null),
        h('div', { class: 'muted' }, `${w.systemName} · ID ${w.id} · ${w.category?.name || ''}${w.controlled ? ' · revision controlled' : ''}`), w.description ? h('div', null, w.description) : null);
    const defs = [['fields', `Fields (${nf}${nc ? `, ${nc} computed` : ''})`], ['tabs', `Tabs (${w.tabs.length})`], ['workflow', `Workflow (${w.states.length} states, ${w.transitions.length} transitions)`], ['scripts', 'Scripts'], ['related', 'Related workspaces'], ['access', 'Access']];
    body.append(h('div', { class: 'tabs' }, defs.map(([k, l]) => h('a', { class: k === sub ? 'on' : '', onclick: () => go({ sub: k }) }, l))));
    body.append(({ fields: wsFields, tabs: wsTabs, workflow: (x) => workflowPane(x), scripts: wsScripts, related: wsRelated, access: wsAccess }[sub])(w));
    root.append(body);
    return root;
}

function fieldTable(fields, area, wsId, prefix) {
    const t = h('table', null, h('tr', null, ['Name', 'ID', 'Type', 'Editability', 'Visibility', 'Picklist', 'Notes'].map((x) => h('th', null, x))));
    for (const f of fields) {
        const c = S.report && CH.get(area, `${wsId}/${prefix}${f.id}`);
        t.append(h('tr', { class: c?.kind }, h('td', null, f.formulaField ? h('span', { class: 'comp', title: 'Computed field (formula text is not available via the API)' }, 'ƒ ') : null, f.name, c ? ' ' : null, c ? badge(c.kind) : null), h('td', { class: 'mono' }, f.id), h('td', null, f.type),
            h('td', null, f.editability), h('td', null, f.visibility), h('td', null, f.picklist ? h('span', { class: 'chip link', onclick: () => go({ view: 'picklists', pick: f.picklist }) }, f.picklist.replace('CUSTOM_LOOKUP_', '')) : ''),
            h('td', { class: 'muted' }, [f.derived ? 'derived' : '', f.fieldLength ? 'length ' + f.fieldLength : '', f.defaultValue ? 'default ' + f.defaultValue : '', (Array.isArray(f.validators) ? f.validators : []).map((v) => v.validatorName).join(', ')].filter(Boolean).join(' · '))));
        if (c?.details?.length) t.append(h('tr', { class: 'changed' }, h('td', { colspan: 7, class: 'muted' }, c.details.map((d) => `${d.path}: ${plain(d.from)} → ${plain(d.to)}`).join('   '))));
    }
    return t;
}
function wsFields(w) {
    const root = h('div'), bySection = new Map();
    for (const f of w.fields) { const k = f.section || '(no section)'; if (!bySection.has(k)) bySection.set(k, []); bySection.get(k).push(f); }
    const order = w.sections.map((s) => s.name);
    for (const [name, fields] of [...bySection].sort((a, b) => (order.indexOf(a[0]) + 1 || 999) - (order.indexOf(b[0]) + 1 || 999))) {
        const sc = w.sections.find((s) => s.name === name);
        fields.sort((a, b) => (sc ? sc.fields.indexOf(a.id) - sc.fields.indexOf(b.id) : 0));
        root.append(h('div', { class: 'card' }, h('div', { class: 't' }, `${name} `, h('span', { class: 'muted' }, `${fields.length} fields`)), h('div', { class: 'c' }, fieldTable(fields, 'fields', w.id, 'details/'))));
    }
    if (w.gridFields.length) root.append(h('h3', null, 'Grid columns'), fieldTable(w.gridFields, 'fields', w.id, 'grid/'));
    for (const v of w.bomViews) root.append(h('h3', null, `BOM view ${v.name}${v.isDefault ? ' (default)' : ''}`), fieldTable(v.fields, 'fields', w.id, `bom${v.id}/`));
    const rem = S.report ? CH.removed('fields', w.id + '/') : [];
    if (rem.length) root.append(h('h3', null, 'Removed fields'), h('div', null, rem.map((c) => h('span', { class: 'chip' }, c.name))));
    return root;
}
function wsTabs(w) {
    const t = h('table', null, h('tr', null, ['#', 'Tab', 'Custom name', 'View', 'Technical name'].map((x) => h('th', null, x))));
    for (const x of w.tabs) { const c = S.report && CH.get('tabs', `${w.id}/${x.viewId}`); t.append(h('tr', { class: c?.kind }, h('td', null, x.displayOrder), h('td', null, x.key, c ? badge(c.kind) : null), h('td', null, x.name), h('td', null, x.viewId), h('td', { class: 'mono' }, x.workspaceTabName))); }
    return t;
}
function wsScripts(w) {
    const us = S.model.usage.usages.filter((u) => u.workspaceId === w.id);
    if (!us.length) return h('p', { class: 'muted' }, 'No scripts are used by this workspace.');
    const t = h('table', null, h('tr', null, ['Script', 'Type', 'Used as', 'Detail'].map((x) => h('th', null, x))));
    for (const u of us) t.append(h('tr', null, h('td', null, scriptLink(u.scriptId, u.scriptName)), h('td', null, u.scriptType), h('td', null, u.via === 'transition' ? `Transition ${u.transitionName}` : 'Workspace script'), h('td', { class: 'muted' }, u.via === 'transition' ? `${u.fromState ?? 'start'} → ${u.toState ?? ''} (${u.detail})` : u.detail)));
    return t;
}
function wsRelated(w) {
    const rel = S.model.relations.filter((r) => r.workspaceId === w.id), inc = S.model.relations.filter((r) => r.relatedWorkspaceId === w.id);
    const out = h('div');
    for (const [title, rows, key] of [['Uses (outgoing)', rel, 'relatedWorkspaceId'], ['Used by (incoming)', inc, 'workspaceId']]) {
        out.append(h('h3', null, title));
        if (!rows.length) out.append(h('div', { class: 'muted' }, 'none'));
        for (const r of rows) out.append(h('span', null, wsLink(r[key]), h('span', { class: 'muted' }, ` ${r.type}  `)));
    }
    return out;
}
function wsAccess(w) {
    const gw = S.model.groupWorkspaces.filter((a) => a.workspaceId === w.id), gr = S.model.groupRoles.filter((a) => a.workspaceId === w.id);
    const t = h('table', null, h('tr', null, ['Group', 'Workspace permissions', 'Workspace roles of the group'].map((x) => h('th', null, x))));
    for (const a of gw) t.append(h('tr', null, h('td', null, h('span', { class: 'chip link', onclick: () => go({ view: 'access', sub: 'groups', group: a.groupId }) }, a.groupName)), h('td', null, a.permissions.join(', ')), h('td', { class: 'muted' }, gr.filter((r) => r.groupId === a.groupId).map((r) => r.roleName).join(', '))));
    return gw.length ? t : h('p', { class: 'muted' }, 'No group has access.');
}

// ---- relationship graph ----------------------------------------------------------------------------------------------
const REL_COLORS = { relationships: 'var(--rel-relationships)', bom: 'var(--rel-bom)', 'managed-items': 'var(--rel-managed)', project: 'var(--rel-project)' };
function viewGraph() {
    const m = S.model, root = h('div', { class: 'split' });
    const types = Object.keys(REL_COLORS), on = new Set((S.nav.types || types.join(',')).split(','));
    const cats = m.categories.map((c) => c.name), order = [...m.workspaces].sort((a, b) => (cats.indexOf(a.category?.name) - cats.indexOf(b.category?.name)) || cmp(a.name, b.name));
    const R = 330, cx = 470, cy = 430, pos = new Map(order.map((w, i) => { const a = (i / order.length) * 2 * Math.PI - Math.PI / 2; return [w.id, { x: cx + R * Math.cos(a), y: cy + R * Math.sin(a), a }]; }));
    const sel = S.nav.ws, rels = m.relations.filter((r) => on.has(r.type) && pos.has(r.workspaceId) && pos.has(r.relatedWorkspaceId));
    const isHot = (r) => sel && (String(r.workspaceId) === String(sel) || String(r.relatedWorkspaceId) === String(sel));
    const svg = sv('svg', { viewBox: '0 0 940 880', width: 940, height: 880 });
    for (const r of rels) {
        const a = pos.get(r.workspaceId), b = pos.get(r.relatedWorkspaceId);
        if (r.workspaceId === r.relatedWorkspaceId) { svg.append(sv('circle', { cx: a.x + 14 * Math.cos(a.a), cy: a.y + 14 * Math.sin(a.a), r: 8, fill: 'none', stroke: REL_COLORS[r.type], 'stroke-width': 1.5, opacity: sel && !isHot(r) ? 0.1 : 0.8 })); continue; }
        const hot = isHot(r);
        svg.append(sv('path', { d: `M${a.x},${a.y} Q${cx},${cy} ${b.x},${b.y}`, fill: 'none', stroke: REL_COLORS[r.type], 'stroke-width': hot ? 2.4 : 1, opacity: sel ? (hot ? 0.95 : 0.07) : 0.4 }, sv('title', null, `${r.workspaceName} → ${r.relatedWorkspaceName} (${r.type})`)));
    }
    const connected = new Set(m.relations.flatMap((r) => [r.workspaceId, r.relatedWorkspaceId]));
    for (const w of order) {
        const p = pos.get(w.id), right = Math.cos(p.a) >= 0, deg = (p.a * 180) / Math.PI, ci = cats.indexOf(w.category?.name);
        const near = sel && (String(w.id) === String(sel) || rels.some((r) => isHot(r) && (r.workspaceId === w.id || r.relatedWorkspaceId === w.id)));
        const changed = S.report && CH.wsCount(w.id);
        svg.append(sv('g', { class: 'node', onclick: () => go({ ws: w.id }), opacity: sel && !near ? 0.35 : 1 },
            sv('circle', { cx: p.x, cy: p.y, r: String(w.id) === String(sel) ? 8 : 5.5, fill: PALETTE(ci), stroke: changed ? 'var(--chg)' : 'var(--bg)', 'stroke-width': changed ? 3 : 1.5 }),
            sv('text', { x: p.x + (right ? 11 : -11), y: p.y + 3.5, 'text-anchor': right ? 'start' : 'end', transform: `rotate(${right ? deg : deg + 180} ${p.x} ${p.y})`, opacity: connected.has(w.id) ? 1 : 0.55 }, w.name),
            sv('title', null, `${w.name} (${w.category?.name || ''})`)));
    }
    const side = h('div', { class: 'side', style: 'width:300px' });
    side.append(h('h3', { style: 'margin-top:0' }, 'Relationship types'), types.map((t) => h('label', { style: 'display:block' }, h('input', { type: 'checkbox', checked: on.has(t), onchange: (e) => { e.target.checked ? on.add(t) : on.delete(t); go({ types: [...on].join(',') || 'none' }); } }), ' ', h('span', { class: 'dot', style: `background:${REL_COLORS[t]}` }), t)),
        h('h3', null, 'Categories'), h('div', { class: 'legend' }, cats.map((c, i) => h('div', null, h('span', { class: 'dot', style: `background:${PALETTE(i)}` }), c))),
        S.report ? h('p', { class: 'muted' }, 'A yellow outline marks workspaces with changes.') : null);
    if (sel && M.ws(sel)) { const w = M.ws(sel); side.append(h('h3', null, w.name), h('div', null, h('span', { class: 'chip link', onclick: () => go({ view: 'workspaces', ws: sel, sub: 'fields' }) }, 'Open workspace')), wsRelated(w), h('div', { class: 'muted' }, 'Click the background to clear the selection.')); }
    else side.append(h('p', { class: 'muted' }, 'Click a workspace to highlight its relationships.'));
    svg.addEventListener('click', (e) => { if (e.target === svg) go({ ws: null }); });
    root.append(side, h('div', { class: 'body' }, svg));
    return root;
}

// ---- workflow diagram ------------------------------------------------------------------------------------------------
function viewWorkflow() {
    const m = S.model, sel = S.nav.ws || m.workspaces.find((w) => w.states.length)?.id, root = h('div', { class: 'split' });
    const items = m.workspaces.filter((w) => w.states.length).sort((a, b) => cmp(a.name, b.name));
    root.append(listPane(items, { selected: sel, onSelect: (id) => go({ ws: id, st: null, tr: null }), placeholder: 'Search workspaces', render: (w) => ({ id: w.id, text: w.name, extra: h('span', { class: 'muted' }, w.states.length) }) }));
    const w = M.ws(sel);
    root.append(h('div', { class: 'body' }, w ? [h('h2', null, `${w.name} workflow`), workflowPane(w)] : h('p', { class: 'muted' }, 'This tenant has no workflows.')));
    return root;
}

function workflowLayout(w) {
    const out = new Map(w.states.map((s) => [s.id, []])), starts = [];
    for (const t of w.transitions) { if (!t.fromState) starts.push(t.toState?.id); else if (t.toState && out.has(t.fromState.id)) out.get(t.fromState.id).push(t.toState.id); }
    const hasIn = new Set(w.transitions.filter((t) => t.toState && t.fromState).map((t) => t.toState.id));
    const roots = starts.length ? starts : w.states.filter((s) => !hasIn.has(s.id)).map((s) => s.id);
    const depth = new Map(); let queue = [];
    for (const r of roots.length ? roots : [w.states[0]?.id]) if (r != null && !depth.has(r)) { depth.set(r, 1); queue.push(r); }
    while (queue.length) { const next = []; for (const id of queue) for (const to of out.get(id) || []) if (!depth.has(to)) { depth.set(to, depth.get(id) + 1); next.push(to); } queue = next; }
    const max = Math.max(1, ...depth.values());
    for (const s of w.states) if (!depth.has(s.id)) depth.set(s.id, max + 1);
    const layers = new Map();
    for (const s of w.states) { const d = depth.get(s.id); if (!layers.has(d)) layers.set(d, []); layers.get(d).push(s); }
    const pos = new Map(), BW = 150, BH = 44;
    for (const [d, list] of layers) list.forEach((s, i) => pos.set(s.id, { x: 70 + d * 230, y: 40 + i * 84, w: BW, h: BH }));
    return { pos, BW, BH, width: 120 + (Math.max(...layers.keys()) + 1) * 230, height: 90 + Math.max(...[...layers.values()].map((l) => l.length)) * 84, hasStart: starts.length > 0 };
}

function workflowPane(w) {
    if (!w.states.length) return h('p', { class: 'muted' }, 'This workspace has no workflow.');
    const L = workflowLayout(w), selSt = S.nav.st, selTr = S.nav.tr, wrap = h('div');
    const svg = sv('svg', { width: L.width, height: L.height, viewBox: `0 0 ${L.width} ${L.height}` });
    svg.append(sv('defs', null, sv('marker', { id: 'arr', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, sv('path', { d: 'M0,0 L10,5 L0,10 z', fill: 'var(--mut)' }))));
    const startPos = { x: 28, y: 40 + 22 };
    if (L.hasStart) svg.append(sv('circle', { cx: startPos.x, cy: startPos.y, r: 9, fill: 'var(--fg)' }), sv('text', { x: startPos.x, y: startPos.y + 24, 'text-anchor': 'middle' }, 'Start'));
    const pairCount = new Map();
    const edges = w.transitions.map((t) => {
        const a = t.fromState ? L.pos.get(t.fromState.id) : null, b = t.toState ? L.pos.get(t.toState.id) : null;
        if (!b || (t.fromState && !a)) return null;
        const key = `${t.fromState?.id ?? 's'}>${t.toState.id}`, n = pairCount.get(key) || 0; pairCount.set(key, n + 1);
        let x1, y1, x2, y2, d, lx, ly;
        if (!a) { x1 = startPos.x + 9; y1 = startPos.y; x2 = b.x; y2 = b.y + b.h / 2; d = `M${x1},${y1} C${(x1 + x2) / 2},${y1} ${(x1 + x2) / 2},${y2} ${x2},${y2}`; lx = (x1 + x2) / 2; ly = (y1 + y2) / 2; }
        else if (a === b) { x1 = a.x + a.w; y1 = a.y + a.h / 2; d = `M${x1 - 20},${a.y} C${x1 - 20},${a.y - 50 - n * 14} ${x1 + 20},${a.y - 50 - n * 14} ${x1 - 50},${a.y}`; lx = x1 - 20; ly = a.y - 38 - n * 14; }
        else if (b.x > a.x) { x1 = a.x + a.w; y1 = a.y + a.h / 2; x2 = b.x; y2 = b.y + b.h / 2; const o = n * 18; d = `M${x1},${y1} C${(x1 + x2) / 2},${y1 + o} ${(x1 + x2) / 2},${y2 + o} ${x2},${y2}`; lx = (x1 + x2) / 2; ly = (y1 + y2) / 2 + o * 0.75; }
        else { const up = a.y + a.h / 2 + 62 + n * 16; x1 = a.x + a.w / 2; y1 = a.y + a.h; x2 = b.x + b.w / 2; y2 = b.y + b.h; d = `M${x1},${y1} C${x1},${up} ${x2},${up} ${x2},${y2}`; lx = (x1 + x2) / 2; ly = Math.max(y1, y2) + 36 + n * 16; }
        return { t, d, lx, ly };
    }).filter(Boolean);
    for (const e of edges) {
        const kind = S.report ? CH.kind('transitions', `${w.id}/${e.t.id}`) : null, on = String(selTr) === String(e.t.id);
        svg.append(sv('path', { d: e.d, class: `edge ${kind || ''} ${on ? 'on' : ''}`, 'marker-end': 'url(#arr)' }), sv('path', { d: e.d, class: 'edge-hit', onclick: () => go({ tr: e.t.id, st: null }) }, sv('title', null, e.t.name)),
            sv('text', { x: e.lx, y: e.ly, 'text-anchor': 'middle', class: 'halo', style: 'cursor:pointer', onclick: () => go({ tr: e.t.id, st: null }) }, e.t.name));
    }
    for (const s of w.states) {
        const p = L.pos.get(s.id), kind = S.report ? CH.kind('states', `${w.id}/${s.id}`) : null;
        svg.append(sv('g', { class: `node st ${s.locked ? 'locked' : ''} ${kind || ''} ${String(selSt) === String(s.id) ? 'on' : ''}`, onclick: () => go({ st: s.id, tr: null }) }, sv('rect', { x: p.x, y: p.y, width: p.w, height: p.h, rx: 8 }),
            sv('text', { x: p.x + p.w / 2, y: p.y + p.h / 2 + 4, 'text-anchor': 'middle', style: 'font-weight:600' }, s.name.length > 22 ? s.name.slice(0, 21) + '…' : s.name), sv('title', null, `${s.name}${s.locked ? ' (locked)' : ''}`)));
    }
    wrap.append(h('div', { class: 'muted' }, 'Layout is generated automatically (the tenant diagram positions are not part of the configuration). Dashed border: locked state. Click a state or transition.'),
        h('div', { style: 'overflow:auto;border:1px solid var(--line);border-radius:8px;margin-top:6px' }, svg));
    const panel = h('div', { class: 'panel' });
    const tr = selTr && w.transitions.find((t) => String(t.id) === String(selTr)), st = selSt && w.states.find((s) => String(s.id) === String(selSt));
    if (tr) {
        const scripts = Object.entries(tr).filter(([k, v]) => /script/i.test(k) && v && v.id != null);
        const known = ['id', 'name', 'fromState', 'toState', 'permission', 'escalationPermission', 'comments', 'approvers', 'customLabel', 'hidden'];
        panel.append(h('h3', { style: 'margin-top:0' }, `Transition ${tr.name}`, S.report && CH.kind('transitions', `${w.id}/${tr.id}`) ? badge(CH.kind('transitions', `${w.id}/${tr.id}`)) : null), kv(
            'From', tr.fromState?.title ?? '(start)', 'To', tr.toState?.title ?? '', 'Permission', tr.permission?.title ?? '', 'Escalation permission', tr.escalationPermission?.title ?? '', 'Comments', tr.comments ?? '',
            'Approvers', (tr.approvers || []).map((a) => a.title || a.id || JSON.stringify(a)).join(', ') || 'none',
            'Scripts', h('span', null, scripts.length ? scripts.map(([k, v]) => h('span', null, scriptLink(v.id, v.title), h('span', { class: 'muted' }, ` ${k}  `))) : 'none'),
            'Other settings', Object.entries(tr).filter(([k, v]) => !known.includes(k) && !/script/i.test(k) && v !== null && v !== false && v !== '').map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ')));
    } else if (st) {
        const outT = w.transitions.filter((t) => t.fromState?.id === st.id), inT = w.transitions.filter((t) => t.toState?.id === st.id);
        panel.append(h('h3', { style: 'margin-top:0' }, `State ${st.name}`), kv('Label', st.customLabel, 'Locked', st.locked ? 'yes' : 'no', 'Hidden', st.hidden ? 'yes' : 'no', 'Description', st.description,
            'Incoming', h('span', null, inT.map((t) => h('span', { class: 'chip link', onclick: () => go({ tr: t.id, st: null }) }, t.name))), 'Outgoing', h('span', null, outT.map((t) => h('span', { class: 'chip link', onclick: () => go({ tr: t.id, st: null }) }, `${t.name} → ${t.toState?.title ?? ''}`)))));
    } else panel.append(h('span', { class: 'muted' }, 'Select a state or transition to see its details (permissions, approvers, scripts).'));
    wrap.append(panel);
    return wrap;
}

// ---- scripts ---------------------------------------------------------------------------------------------------------
function viewScripts() {
    const m = S.model, type = S.nav.type || '', only = S.nav.only || '';
    let items = [...m.scripts].sort((a, b) => cmp(a.uniqueName, b.uniqueName));
    const unused = new Set(m.usage.unused.map((u) => u.id));
    if (type) items = items.filter((s) => s.scriptType === type);
    if (only === 'unused') items = items.filter((s) => unused.has(s.id));
    if (only === 'changed' && S.report) items = items.filter((s) => CH.get('scripts', s.id));
    const sel = S.nav.script || items[0]?.id, root = h('div', { class: 'split' });
    const side = listPane(items, { selected: sel, onSelect: (id) => go({ script: id }), placeholder: 'Search scripts', render: (s) => ({ id: s.id, text: `${s.uniqueName} ${s.displayName}`, label: s.uniqueName, extra: [S.report && CH.get('scripts', s.id) ? badge(CH.kind('scripts', s.id)) : null, h('span', { class: 'muted' }, s.scriptType === 'LIBRARY' ? 'lib' : s.scriptType[0])] }) });
    const filters = h('div', { style: 'display:flex;gap:6px;margin-bottom:6px' },
        h('select', { onchange: (e) => go({ type: e.target.value || null }) }, [['', 'All types'], ...[...new Set(m.scripts.map((s) => s.scriptType))].sort().map((t) => [t, t])].map(([v, l]) => h('option', { value: v, selected: v === type }, l))),
        h('select', { onchange: (e) => go({ only: e.target.value || null }) }, [['', 'All scripts'], ['unused', 'Unused only'], ...(S.report ? [['changed', 'Changed only']] : [])].map(([v, l]) => h('option', { value: v, selected: v === only }, l))));
    side.prepend(filters);
    root.append(side);
    const s = M.script(sel), body = h('div', { class: 'body' });
    if (!s) { body.append(h('p', { class: 'muted' }, 'No scripts match.')); root.append(body); return root; }
    const dependents = m.deps.filter((d) => d.dependsOnId === s.id), uses = m.usage.usages.filter((u) => u.scriptId === s.id), ch = S.report && CH.get('scripts', s.id);
    body.append(h('h2', null, s.uniqueName, ' ', ch ? badge(ch.kind) : null), h('div', { class: 'muted' }, `${s.scriptType} · ID ${s.id} · version ${s.version} · ${s.codeLines} lines`), s.displayName ? h('div', null, s.displayName) : null);
    body.append(h('h3', null, 'Depends on library scripts'), s.dependsOn.length ? s.dependsOn.map((d) => scriptLink(d.id, d.title)) : h('span', { class: 'muted' }, 'none'));
    if (s.scriptType === 'LIBRARY') body.append(h('h3', null, `Used by ${dependents.length} scripts`), dependents.length ? dependents.map((d) => scriptLink(d.scriptId, d.scriptName)) : h('span', { class: 'muted' }, 'no script'));
    body.append(h('h3', null, `Used in ${uses.length} places`));
    if (uses.length) { const t = h('table', null, h('tr', null, ['Workspace', 'Used as', 'Detail'].map((x) => h('th', null, x)))); for (const u of uses) t.append(h('tr', null, h('td', null, wsLink(u.workspaceId, u.workspaceName)), h('td', null, u.via === 'transition' ? `Transition ${u.transitionName}` : 'Workspace script'), h('td', { class: 'muted' }, u.via === 'transition' ? `${u.fromState ?? 'start'} → ${u.toState ?? ''} (${u.detail})` : u.detail))); body.append(t); }
    else body.append(h('span', { class: 'muted' }, unused.has(s.id) ? 'Not used by any workspace or script.' : 'Not used directly by a workspace (it may be used through other scripts).'));
    const src = h('div', null, h('span', { class: 'muted' }, 'Loading source…'));
    body.append(h('h3', null, 'Source'), src);
    api(`/api/explorer/script?extract=${S.cur}&id=${s.id}`).then((code) => {
        clear(src);
        const diff = ch?.details?.find((d) => d.source);
        if (diff) src.append(h('div', { class: 'muted' }, `Changes since ${S.base}`), h('pre', { class: 'src' }, diff.source.map(([t, l]) => h('span', { class: t === '+' ? 'ln-add' : t === '-' ? 'ln-rem' : 'ln-ctx' }, `${t === '…' ? '…' : t} ${l}`))), h('h3', null, 'Full source'));
        src.append(h('pre', { class: 'src' }, code.split('\n').map((l, i) => h('div', null, h('span', { class: 'ln' }, i + 1), l))));
    }).catch((e) => { clear(src); src.append(h('span', { class: 'comp' }, e.message)); });
    root.append(body);
    return root;
}

// ---- access ----------------------------------------------------------------------------------------------------------
function viewAccess() {
    const m = S.model, sub = S.nav.sub || 'groups';
    const root = h('div', { class: 'split', style: 'flex-direction:column' });
    root.append(h('div', { class: 'tabs', style: 'margin:0;padding:4px 12px 0' }, [['groups', 'Groups'], ['roles', 'Roles'], ['users', 'Users'], ['matrix', 'Permission matrix']].map(([k, l]) => h('a', { class: k === sub ? 'on' : '', onclick: () => go({ sub: k }) }, l))));
    const inner = h('div', { class: 'split', style: 'flex:1;min-height:0' });
    root.append(inner);
    const chg = (area, id) => (S.report && CH.get(area, id) ? badge(CH.kind(area, id)) : null);
    if (sub === 'groups') {
        const items = [...m.groups].sort((a, b) => cmp(a.shortName, b.shortName)), sel = S.nav.group || items[0]?.id;
        inner.append(listPane(items, { selected: sel, onSelect: (id) => go({ group: id }), placeholder: 'Search groups', render: (g) => ({ id: g.id, text: g.shortName, extra: chg('groups', g.id) }) }));
        const g = M.group(sel), body = h('div', { class: 'body' });
        if (g) {
            const users = m.userGroups.filter((a) => a.groupId === g.id), roles = m.groupRoles.filter((a) => a.groupId === g.id), wss = m.groupWorkspaces.filter((a) => a.groupId === g.id);
            body.append(h('h2', null, g.shortName), h('div', { class: 'muted' }, g.longName), h('h3', null, `Users (${users.length})`), users.map((u) => h('span', { class: 'chip' }, u.userId)),
                h('h3', null, `Roles (${roles.length})`), roles.map((r) => h('span', { class: 'chip link', onclick: () => go({ sub: 'roles', role: r.roleId }) }, r.roleName)),
                h('h3', null, `Workspace access (${wss.length})`), wss.map((a) => h('span', null, wsLink(a.workspaceId, a.workspaceName), h('span', { class: 'muted' }, ` ${a.permissions.join('/')}  `))));
        }
        inner.append(body);
    } else if (sub === 'roles') {
        const items = [...m.roles].sort((a, b) => cmp(a.shortName, b.shortName)), sel = S.nav.role || items[0]?.id;
        inner.append(listPane(items, { selected: sel, onSelect: (id) => go({ role: id }), placeholder: 'Search roles', render: (r) => ({ id: r.id, text: `${r.shortName} ${M.wsName(r.workspaceId)}`, label: r.shortName, extra: chg('roles', r.id) }) }));
        const r = M.role(sel), body = h('div', { class: 'body' });
        if (r) {
            const byName = new Map(m.permissions.map((p) => [p.name, p])), groups = new Map();
            for (const n of r.permissions) { const p = byName.get(n), gname = p?.groupName || 'Other'; if (!groups.has(gname)) groups.set(gname, []); groups.get(gname).push(p?.title || n); }
            const gs = [...new Set(m.groupRoles.filter((a) => a.roleId === r.id).map((a) => [a.groupId, a.groupName].join('|')))].map((x) => x.split('|'));
            body.append(h('h2', null, r.shortName, ' ', chg('roles', r.id)), h('div', { class: 'muted' }, `${r.longName}${r.workspaceId ? ' · workspace ' + M.wsName(r.workspaceId) : ''}${r.isSystemManaged ? ' · system managed' : ''}`),
                h('h3', null, `Assigned to ${gs.length} groups`), gs.map(([id, n]) => h('span', { class: 'chip link', onclick: () => go({ sub: 'groups', group: id }) }, n)), h('h3', null, `${r.permissions.length} permissions`),
                [...groups].sort((a, b) => cmp(a[0], b[0])).map(([g, ps]) => h('div', null, h('strong', null, g + ': '), ps.map((p) => h('span', { class: 'chip' }, p)))));
        }
        inner.append(body);
    } else if (sub === 'users') {
        const t = h('table', null, h('tr', null, ['User', 'Name', 'Email', 'License', 'Active', 'Admin', 'Groups'].map((x) => h('th', null, x))));
        for (const u of m.users) t.append(h('tr', { class: S.report && CH.kind('users', u.userId) }, h('td', { class: 'mono' }, u.userId), h('td', null, u.displayName), h('td', null, u.email), h('td', null, u.licenseType), h('td', null, u.active), h('td', null, u.tenantAdmin ? 'yes' : ''),
            h('td', null, m.userGroups.filter((a) => a.userId === u.userId).map((a) => h('span', { class: 'chip link', onclick: () => go({ sub: 'groups', group: a.groupId }) }, a.groupName)))));
        inner.append(h('div', { class: 'body' }, t));
    } else {
        const gsel = S.nav.pg || '', rq = (S.nav.rq || '').toLowerCase();
        const perms = [...m.permissions].filter((p) => !gsel || p.groupName === gsel).sort((a, b) => cmp(a.groupName, b.groupName) || cmp(a.title, b.title));
        const roles = m.roles.filter((r) => !rq || r.shortName.toLowerCase().includes(rq)).sort((a, b) => cmp(a.shortName, b.shortName));
        const t = h('table', { class: 'matrix' }, h('tr', null, h('th', { class: 'r' }, 'Role'), perms.map((p) => h('th', { class: 'rot', title: p.longName || p.title }, h('div', null, `${p.groupName}: ${p.title}`)))));
        for (const r of roles) { const set = new Set(r.permissions); t.append(h('tr', null, h('td', { class: 'r' }, r.shortName), perms.map((p) => h('td', { class: set.has(p.name) ? 'on' : '', title: set.has(p.name) ? `${r.shortName}: ${p.title}` : null })))); }
        inner.append(h('div', { class: 'body' }, h('div', { style: 'display:flex;gap:8px;margin-bottom:8px' }, h('select', { onchange: (e) => go({ pg: e.target.value || null }) }, [['', 'All permission groups'], ...[...new Set(m.permissions.map((p) => p.groupName))].sort().map((g) => [g, g])].map(([v, l]) => h('option', { value: v, selected: v === gsel }, l))),
            h('input', { type: 'search', placeholder: 'Filter roles', value: S.nav.rq || '', onchange: (e) => go({ rq: e.target.value || null }) }), h('span', { class: 'muted' }, `${roles.length} roles × ${perms.length} permissions`)), t));
    }
    return root;
}

// ---- picklists -------------------------------------------------------------------------------------------------------
function viewPicklists() {
    const m = S.model, items = [...m.picklists].sort((a, b) => cmp(a.name, b.name)), sel = S.nav.pick || items[0]?.id, root = h('div', { class: 'split' });
    root.append(listPane(items, { selected: sel, onSelect: (id) => go({ pick: id }), placeholder: 'Search picklists', render: (p) => ({ id: p.id, text: `${p.name} ${p.id}`, label: p.name, extra: [S.report && CH.get('picklists', p.id) ? badge(CH.kind('picklists', p.id)) : null, h('span', { class: 'muted' }, p.values ? p.values.length : 'ws')] }) }));
    const p = items.find((x) => String(x.id) === String(sel)), body = h('div', { class: 'body' });
    if (p) {
        const ch = S.report && CH.get('picklists', p.id);
        const users = m.workspaces.flatMap((w) => [...w.fields, ...w.gridFields].filter((f) => f.picklist === p.id).map((f) => ({ w, f })));
        body.append(h('h2', null, p.name, ' ', ch ? badge(ch.kind) : null), h('div', { class: 'muted mono' }, p.id), p.workspaceId != null ? h('p', null, 'Workspace-based picklist: offers the items of ', wsLink(p.workspaceId)) : null);
        if (p.values) { const removed = (ch?.details || []).filter((d) => d.path.startsWith('values[') && d.to === 'removed').map((d) => d.path.slice(7, -1)), added = new Set((ch?.details || []).filter((d) => d.path.startsWith('values[') && d.to === 'added').map((d) => d.path.slice(7, -1)));
            body.append(h('h3', null, `${p.values.length} values`), h('table', null, h('tr', null, h('th', null, 'ID'), h('th', null, 'Value')), p.values.map((v) => h('tr', { class: added.has(v.label) ? 'added' : '' }, h('td', null, v.id), h('td', null, v.label)))), removed.length ? h('p', { class: 'muted' }, 'Removed: ' + removed.join(', ')) : null,
                ch ? h('div', { class: 'muted' }, (ch.details || []).filter((d) => !d.path.startsWith('values[')).map((d) => `${d.path}: ${d.from} → ${d.to}`).join(' · ')) : null); }
        body.append(h('h3', null, `Used by ${users.length} fields`), users.map(({ w, f }) => h('span', { class: 'chip link', onclick: () => go({ view: 'workspaces', ws: w.id, sub: 'fields' }) }, `${w.name} › ${f.name}`)));
    }
    root.append(body);
    return root;
}

// ---- timeline of system and setup log --------------------------------------------------------------------------------
function viewTimeline() {
    const L = S.logs, root = h('div', { class: 'body' }), nav = S.nav;
    const kind = nav.log || 'both', user = nav.user || '', action = nav.action || '', q = (nav.q || '').toLowerCase(), day = nav.day || '';
    const all = [...(kind !== 'setup' ? L.system.map((e) => ({ ...e, log: 'system' })) : []), ...(kind !== 'system' ? L.setup.map((e) => ({ ...e, log: 'setup' })) : [])];
    const text = (e) => `${e.action} ${e.description || ''} ${e.area || ''} ${e.item?.title || ''} ${e.user?.name || ''} ${(e.details || []).map((d) => d.description || `${d.field} ${d.oldValue} ${d.newValue}`).join(' ')}`.toLowerCase();
    let ev = all.filter((e) => (!user || e.user?.name === user) && (!action || e.action === action) && (!q || text(e).includes(q)));
    root.append(h('h2', null, 'Activity timeline'), h('div', { class: 'muted' }, `${L.system.length} system log and ${L.setup.length} setup log entries stored in ${L.extracts.length} extracts (first system entry ${fmtTime(L.firstLogged.system) || 'none'}, first setup entry ${fmtTime(L.firstLogged.setup) || 'none'}). Each extract only adds entries since the previous one.`));
    const opts = (vals, cur) => [h('option', { value: '' }, 'All'), ...vals.map((v) => h('option', { value: v, selected: v === cur }, v))];
    root.append(h('div', { style: 'display:flex;gap:10px;margin:10px 0;flex-wrap:wrap;align-items:center' },
        h('label', null, 'Log ', h('select', { onchange: (e) => go({ log: e.target.value === 'both' ? null : e.target.value, day: null }) }, [['both', 'System and setup'], ['system', 'System log'], ['setup', 'Setup log']].map(([v, l]) => h('option', { value: v, selected: v === kind }, l)))),
        h('label', null, 'User ', h('select', { onchange: (e) => go({ user: e.target.value || null }) }, opts([...new Set(all.map((e) => e.user?.name).filter(Boolean))].sort(), user))),
        h('label', null, 'Action ', h('select', { onchange: (e) => go({ action: e.target.value || null }) }, opts([...new Set(all.map((e) => e.action).filter(Boolean))].sort(), action))),
        h('input', { type: 'search', placeholder: 'Search text', value: nav.q || '', onchange: (e) => go({ q: e.target.value || null }) }), day ? h('a', { class: 'btn', onclick: () => go({ day: null }) }, `Day ${day} ×`) : null));
    if (!ev.length) { root.append(h('p', { class: 'muted' }, 'No log entries match.')); return root; }
    // histogram per day (per hour if the span is short), stacked system / setup, with markers for extracts
    const times = ev.map((e) => Date.parse(e.timestamp)), t0 = Math.min(...times), t1 = Math.max(...times), hourly = t1 - t0 < 4 * 864e5, step = hourly ? 36e5 : 864e5;
    const bucket = (t) => Math.floor(t / step) * step, keyOf = (b) => new Date(b).toISOString().slice(0, hourly ? 13 : 10);
    const b0 = bucket(t0), nb = Math.min(2000, Math.floor((bucket(t1) - b0) / step) + 1), bins = Array.from({ length: nb }, () => ({ system: 0, setup: 0 }));
    for (const e of ev) bins[Math.min(nb - 1, Math.floor((bucket(Date.parse(e.timestamp)) - b0) / step))][e.log]++;
    const mx = Math.max(...bins.map((b) => b.system + b.setup)), W = 1000, H = 160, bw = Math.max(2, Math.min(40, (W - 50) / nb)), x = (i) => 40 + i * ((W - 50) / nb);
    const svg = sv('svg', { viewBox: `0 0 ${W} ${H + 30}`, width: '100%', style: 'max-width:1100px' });
    svg.append(sv('line', { x1: 40, x2: W, y1: H, y2: H, stroke: 'var(--line)' }), sv('text', { x: 36, y: 12, 'text-anchor': 'end' }, mx), sv('text', { x: 36, y: H, 'text-anchor': 'end' }, '0'));
    bins.forEach((b, i) => {
        const hs = (b.system / mx) * (H - 16), hp = (b.setup / mx) * (H - 16), key = keyOf(b0 + i * step), on = day && key === day;
        svg.append(sv('g', { class: 'node', onclick: () => go({ day: on ? null : key }) }, sv('rect', { x: x(i), y: 0, width: bw, height: H, fill: 'transparent' }), sv('rect', { x: x(i), y: H - hs, width: bw - 1, height: hs, fill: 'var(--acc-fill)', opacity: day && !on ? 0.35 : 1 }), sv('rect', { x: x(i), y: H - hs - hp, width: bw - 1, height: hp, fill: 'var(--chg-fill)', opacity: day && !on ? 0.35 : 1 }), sv('title', null, `${key}: ${b.system} system, ${b.setup} setup`)));
    });
    const lab = Math.max(1, Math.ceil(nb / 10));
    bins.forEach((b, i) => { if (i % lab === 0) svg.append(sv('text', { x: x(i), y: H + 14 }, keyOf(b0 + i * step).slice(hourly ? 5 : 0))); });
    for (const e of L.extracts) { const t = Date.parse(e.extractedAt); if (t >= b0 && t <= b0 + nb * step) { const xx = 40 + ((t - b0) / step) * ((W - 50) / nb); svg.append(sv('line', { x1: xx, x2: xx, y1: 0, y2: H, stroke: 'var(--rem)', 'stroke-dasharray': '3 3' }), sv('text', { x: xx > W - 60 ? xx - 3 : xx + 3, y: 24, 'text-anchor': xx > W - 60 ? 'end' : 'start', style: 'fill:var(--rem)' }, 'extract'), sv('title', null, e.timestamp)); } }
    root.append(h('div', { class: 'legend' }, h('span', null, h('span', { class: 'dot', style: 'background:var(--acc-fill)' }), 'System log'), h('span', null, h('span', { class: 'dot', style: 'background:var(--chg-fill)' }), 'Setup log'), h('span', null, h('span', { class: 'dot', style: 'background:var(--rem-fill)' }), 'Extract time (dashed)'), h('span', { class: 'muted' }, `per ${hourly ? 'hour' : 'day'}, click a bar to filter`)), svg);
    // top actions and users
    const top = (fn) => Object.entries(ev.reduce((a, e) => { const k = fn(e); if (k) a[k] = (a[k] || 0) + 1; return a; }, {})).sort((a, b) => b[1] - a[1]).slice(0, 8);
    const bars = (title, rows, prop) => { const m = Math.max(1, ...rows.map((r) => r[1])); return h('div', { style: 'flex:1;min-width:300px' }, h('h3', null, title), rows.map(([k, n]) => h('div', { class: 'bar', style: 'cursor:pointer', onclick: () => go({ [prop]: k }) }, h('span', { class: 'l', title: k }, k), h('span', { class: 'b', style: `width:${(n / m) * 200}px` }), n))); };
    root.append(h('div', { class: 'row' }, bars('Top actions', top((e) => e.action), 'action'), bars('Top users', top((e) => e.user?.name), 'user'), bars('Most active workspaces and areas', top((e) => (e.item ? M.wsName(e.item.workspaceId) : e.area)), 'q')));
    // event list, newest first
    if (day) ev = ev.filter((e) => e.timestamp.startsWith(day));
    ev.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
    const limit = Number(nav.limit || 200), t = h('table', null, h('tr', null, ['Time (UTC)', 'Log', 'Action', 'User', 'Target', 'Description / details'].map((x) => h('th', null, x))));
    for (const e of ev.slice(0, limit)) {
        const det = e.log === 'system' ? (e.details || []).map((d) => `${d.field}: ${plain(d.oldValue)} → ${plain(d.newValue)}`) : (e.details || []).map((d) => d.description);
        t.append(h('tr', null, h('td', { class: 'mono' }, e.timestamp.slice(0, 19).replace('T', ' ')), h('td', null, e.log), h('td', null, e.action), h('td', null, e.user?.name || e.invoker || ''),
            h('td', null, e.item ? h('span', { class: 'chip link', onclick: () => go({ view: 'workspaces', ws: e.item.workspaceId }) }, `${M.wsName(e.item.workspaceId)}: ${e.item.title}`) : e.area), h('td', null, e.description, det.length ? h('div', { class: 'muted' }, det.slice(0, 6).join(' | ') + (det.length > 6 ? ` … (+${det.length - 6})` : '')) : null)));
    }
    root.append(h('h3', null, `${ev.length} events`), t, ev.length > limit ? h('p', null, h('a', { class: 'btn', onclick: () => go({ limit: limit + 500 }) }, `Show ${Math.min(500, ev.length - limit)} more`)) : null);
    return root;
}

// ---- changes (compare mode) ------------------------------------------------------------------------------------------
function viewChanges() {
    const root = h('div', { class: 'body' });
    if (!S.report) { root.append(h('h2', null, 'Changes'), h('p', { class: 'muted' }, 'Choose an older extract in "Compare with" (top right) to see what changed.')); return root; }
    const r = S.report, t = r.totals, sel = S.nav.area || '';
    root.append(h('h2', null, 'Changes'), h('div', { class: 'muted' }, `${r.from.timestamp} (${r.from.tenantVersion || '?'}) → ${r.to.timestamp} (${r.to.tenantVersion || '?'})`));
    if (r.from.tenantVersion && r.to.tenantVersion && r.from.tenantVersion !== r.to.tenantVersion) root.append(h('div', { class: 'panel', style: 'background:var(--chgbg)' }, `The tenant software version changed (${r.from.tenantVersion} → ${r.to.tenantVersion}). Some differences may result from the update.`));
    root.append(h('div', { class: 'tiles' }, [['added', '+', t.added], ['changed', '~', t.changed], ['removed', '−', t.removed]].map(([k, g, n]) => h('div', { class: 'tile ' + k }, h('div', { class: 'n' }, `${g} ${n}`), k[0].toUpperCase() + k.slice(1)))));
    const areas = r.areas.filter((a) => a.total), mx = Math.max(1, ...areas.map((a) => a.total));
    if (!areas.length) { root.append(h('p', null, 'No configuration differences between these two extracts.')); return root; }
    root.append(h('h3', null, 'Changes per area'), areas.map((a) => h('div', { class: 'bar', style: 'cursor:pointer', onclick: () => go({ area: a.key }) }, h('span', { class: 'l' }, a.title),
        ['added', 'changed', 'removed'].map((k) => h('span', { class: 'b', style: `width:${(a[k] / mx) * 360}px;background:var(--${{ added: 'add', changed: 'chg', removed: 'rem' }[k]}-fill);margin-right:1px`, title: `${k}: ${a[k]}` })), a.total)));
    for (const a of areas.filter((x) => !sel || x.key === sel)) {
        root.append(h('h3', null, a.title, ' ', h('span', { class: 'muted' }, a.total)));
        let ctx = null;
        for (const c of a.changes.slice(0, 400)) {
            if (c.context !== ctx) { ctx = c.context; if (ctx) root.append(h('div', { class: 'group' }, ctx)); }
            const head = h('div', null, badge(c.kind), ' ', h('strong', null, c.name), c.previousName ? h('span', { class: 'muted' }, ` (was ${c.previousName})`) : null);
            if (!c.details?.length) { root.append(h('div', { class: 'card' }, h('div', { class: 'c' }, head))); continue; }
            const t2 = h('table', null, h('tr', null, ['Property', 'Before', 'After'].map((x) => h('th', null, x))), c.details.map((d) => d.source ? h('tr', null, h('td', null, d.path), h('td', { colspan: 2 }, h('pre', { class: 'src' }, d.source.map(([k, l]) => h('span', { class: k === '+' ? 'ln-add' : k === '-' ? 'ln-rem' : 'ln-ctx' }, `${k} ${l}`)))))
                : d.added || d.removed ? h('tr', null, h('td', null, d.path), h('td', { colspan: 2 }, (d.removed || []).map((x) => h('span', { class: 'chip', style: 'color:var(--rem)' }, '− ' + x)), (d.added || []).map((x) => h('span', { class: 'chip', style: 'color:var(--add)' }, '+ ' + x))))
                : h('tr', null, h('td', null, d.path), h('td', { style: 'background:var(--rembg)' }, fmtVal(d.from)), h('td', { style: 'background:var(--addbg)' }, fmtVal(d.to)))));
            const det = h('details', { class: 'card' }, h('summary', { class: 't' }, head), h('div', { class: 'c' }, t2));
            root.append(det);
        }
        if (a.changes.length > 400) root.append(h('p', { class: 'muted' }, `… ${a.changes.length - 400} more (open the HTML report for the full list)`));
    }
    return root;
}

// ---- bootstrap -------------------------------------------------------------------------------------------------------
const RENDER = { overview: viewOverview, workspaces: viewWorkspaces, graph: viewGraph, workflow: viewWorkflow, scripts: viewScripts, access: viewAccess, picklists: viewPicklists, timeline: viewTimeline, changes: viewChanges };
function render() {
    const nav = document.getElementById('nav'), main = document.getElementById('main'), v = RENDER[S.nav.view] ? S.nav.view : 'overview';
    clear(nav).append(...VIEWS.filter(([k]) => k !== 'changes' || S.report).map(([k, l]) => h('a', { class: k === v ? 'on' : '', onclick: () => go({ view: k, sub: null }) }, l, k === 'changes' && S.report ? ` (${S.report.totals.total})` : '')));
    const keep = main.scrollTop;
    try { clear(main).append(RENDER[v]()); } catch (e) { clear(main).append(h('pre', { class: 'pad' }, 'Error: ' + e.stack)); }
    main.scrollTop = keep;
}

async function load(extract, compare) {
    document.getElementById('main').replaceChildren(h('p', { class: 'muted pad' }, 'Loading…'));
    S.cur = extract; S.base = compare || null; setParams(extract, compare);
    const jobs = [api(`/api/explorer/model?extract=${extract}`), api(`/api/explorer/logs?extract=${extract}`), compare ? api(`/api/explorer/changes?from=${compare}&to=${extract}`) : null];
    [S.model, S.logs, S.report] = await Promise.all(jobs);
    CH.build(S.report);
    document.getElementById('btn-excel').href = `/api/explorer/excel?extract=${extract}`;
    const older = S.extracts.filter((e) => e.timestamp < extract);
    const cmpSel = document.getElementById('sel-compare');
    clear(cmpSel).append(h('option', { value: '' }, 'Nothing'), ...older.slice().reverse().map((e) => h('option', { value: e.timestamp, selected: e.timestamp === compare }, stampLabel(e))));
    if (S.nav.view === 'changes' && !S.report) go({ view: 'overview' }); else render();
}

function initTheme() {
    const sel = document.getElementById('sel-theme'), mq = matchMedia('(prefers-color-scheme: dark)');
    const apply = () => { const t = new URLSearchParams(location.search).get('theme') || localStorage.getItem('explorer-theme') || 'auto'; document.documentElement.setAttribute('data-theme', t === 'auto' ? (mq.matches ? 'dark' : 'light') : t); };
    sel.value = localStorage.getItem('explorer-theme') || 'auto';
    sel.addEventListener('change', () => { localStorage.setItem('explorer-theme', sel.value); apply(); });
    mq.addEventListener('change', apply);
}

(async () => {
    try {
        initTheme();
        const d = await api('/api/explorer/extracts');
        S.extracts = d.extracts; document.getElementById('tenant').textContent = d.tenant;
        if (!S.extracts.length) { document.getElementById('main').replaceChildren(h('p', { class: 'pad' }, 'No extracts found. Run the tenant-configuration-extract skill first.')); return; }
        const q = new URLSearchParams(location.search), latest = S.extracts[S.extracts.length - 1].timestamp, extract = S.extracts.some((e) => e.timestamp === q.get('extract')) ? q.get('extract') : latest;
        const sel = document.getElementById('sel-extract');
        sel.append(...S.extracts.slice().reverse().map((e) => h('option', { value: e.timestamp, selected: e.timestamp === extract }, stampLabel(e))));
        sel.addEventListener('change', () => load(sel.value, null));
        document.getElementById('sel-compare').addEventListener('change', (e) => load(S.cur, e.target.value || null));
        window.addEventListener('hashchange', () => { readHash(); if (S.model) render(); });
        readHash();
        await load(extract, S.extracts.some((e) => e.timestamp === q.get('compare')) ? q.get('compare') : null);
    } catch (e) { document.getElementById('main').replaceChildren(h('pre', { class: 'pad' }, 'Error: ' + e.message)); }
})();
