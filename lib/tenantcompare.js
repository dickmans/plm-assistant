// Compares two tenant configuration extracts (see tenantextract.js) and produces a change list, a JSON file and a self-contained HTML report.
const fs      = require('fs');
const path    = require('path');
const config  = require('./config');
const extract = require('./tenantextract');

const AREAS = [
    ['tenant', 'Tenant version and general settings'], ['menu', 'Main menu categories'], ['workspaces', 'Workspaces'], ['tabs', 'Workspace tabs'],
    ['sections', 'Sections'], ['fields', 'Fields'], ['computed', 'Computed fields'], ['states', 'Workflow states'], ['transitions', 'Workflow transitions'],
    ['relationships', 'Workspace relationships'], ['picklists', 'Picklists'], ['scripts', 'Scripts and sources'], ['script-usage', 'Script usage by workspaces'],
    ['script-deps', 'Script dependencies on libraries'], ['users', 'Users'], ['groups', 'Groups'], ['roles', 'Roles'],
    ['user-groups', 'User/group assignments'], ['group-roles', 'Group/role assignments'], ['group-workspaces', 'Group workspace access']
];

const readJson = (dir, rel, fallback) => { try { return JSON.parse(fs.readFileSync(path.join(dir, rel), 'utf8')); } catch { return fallback; } };
const stable   = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((y) => [y, x[y]])) : x));

// ---- loading an extract into keyed entity maps ----------------------------------------------------------------------

function loadExtract(dir) {
    const wsDirs = fs.existsSync(path.join(dir, 'workspaces')) ? fs.readdirSync(path.join(dir, 'workspaces')).sort() : [];
    const ws = wsDirs.map((d) => {
        const rel = (f, fb) => readJson(dir, `workspaces/${d}/${f}`, fb);
        return { workspace: rel('workspace.json', {}), tabs: rel('tabs.json', []), sections: rel('sections.json', []), fields: rel('fields.json', []), gridFields: rel('grid-fields.json', []), bomViews: rel('bom-views.json', []), states: rel('workflow-states.json', []), transitions: rel('workflow-transitions.json', []) };
    });
    return {
        dir, manifest: readJson(dir, 'manifest.json', {}), version: readJson(dir, 'version.json', {}), settings: readJson(dir, 'general-settings.json', []), categories: readJson(dir, 'menu-categories.json', []),
        ws, relations: readJson(dir, 'workspace-relationships.json', []), computed: readJson(dir, 'computed-fields.json', []), users: readJson(dir, 'users.json', []), groups: readJson(dir, 'groups.json', []),
        roles: readJson(dir, 'roles.json', []), userGroups: readJson(dir, 'assignments/user-groups.json', []), groupRoles: readJson(dir, 'assignments/group-roles.json', []),
        groupWorkspaces: readJson(dir, 'assignments/group-workspaces.json', []), picklists: readJson(dir, 'picklists.json', []), scripts: readJson(dir, 'scripts/index.json', []), usage: readJson(dir, 'scripts/usage.json', { usages: [] }).usages, deps: readJson(dir, 'scripts/dependencies.json', [])
    };
}

// area -> Map(key -> { name, context, data })
function entities(x) {
    const A = Object.fromEntries(AREAS.map(([k]) => [k, new Map()]));
    const put = (area, key, name, data, context = '', wsId = null) => A[area].set(String(key), { name, context, data, wsId });
    put('tenant', 'version', 'Tenant software version', { release: x.version.release, buildDate: x.version.buildDate, sourceRevision: x.version.sourceRevision });
    for (const s of x.settings) put('tenant', s.type, `General setting ${s.type}`, s);
    for (const c of x.categories) put('menu', c.name, c.name, { icon: c.icon, displayOrder: c.displayOrder, workspaces: c.workspaces });
    for (const w of x.ws) {
        const W = w.workspace, ctx = W.name;
        put('workspaces', W.id, W.name, W, '', W.id);
        for (const t of w.tabs) put('tabs', `${W.id}/${t.viewId}`, t.key, t, ctx, W.id);
        for (const s of w.sections) put('sections', `${W.id}/${s.id}`, s.name, s, ctx, W.id);
        for (const f of w.fields) put('fields', `${W.id}/details/${f.id}`, f.name, f, ctx, W.id);
        for (const f of w.gridFields) put('fields', `${W.id}/grid/${f.id}`, `${f.name} (grid)`, f, ctx, W.id);
        for (const v of w.bomViews) for (const f of v.fields) put('fields', `${W.id}/bom${v.id}/${f.id}`, `${f.name} (BOM view ${v.name})`, f, ctx, W.id);
        for (const s of w.states) put('states', `${W.id}/${s.id}`, s.name, s, ctx, W.id);
        for (const t of w.transitions) put('transitions', `${W.id}/${t.id}`, `${t.name} (${t.fromState?.title ?? 'start'} to ${t.toState?.title ?? 'end'})`, t, ctx, W.id);
    }
    for (const c of x.computed) put('computed', `${c.workspaceId}/${c.view}/${c.fieldId}`, `${c.fieldName}${c.view === 'details' ? '' : ' (' + c.view + ')'}`, { type: c.type, section: c.section, editability: c.editability, formulaAvailable: c.formulaAvailable }, c.workspaceName, c.workspaceId);
    for (const r of x.relations) put('relationships', `${r.workspaceId}|${r.type}|${r.relatedWorkspaceId}`, `${r.workspaceName} to ${r.relatedWorkspaceName} (${r.type})`, {}, '', r.workspaceId);
    for (const pl of x.picklists) put('picklists', pl.id, pl.name, { name: pl.name, workspaceId: pl.workspaceId, values: pl.values });
    for (const s of x.scripts) { const { sourceFile, codeLines, ...rest } = s; put('scripts', s.id, s.uniqueName, rest); }
    for (const u of x.usage) put('script-usage', `${u.scriptId}|${u.workspaceId}|${u.via}|${u.transitionId ?? ''}|${u.detail}`, `${u.scriptName} used in ${u.workspaceName} (${u.via === 'transition' ? 'transition ' + u.transitionName : u.detail})`, {});
    for (const d of x.deps) put('script-deps', `${d.scriptId}|${d.dependsOnId}`, `${d.scriptName} depends on ${d.dependsOnName}`, {});
    for (const u of x.users) put('users', u.userId, u.displayName || u.userId, u);
    for (const g of x.groups) put('groups', g.id, g.shortName, g);
    for (const r of x.roles) put('roles', r.id, r.shortName, r);
    for (const a of x.userGroups) put('user-groups', `${a.userId}|${a.groupId}`, `${a.userId} in group ${a.groupName}`, {});
    for (const a of x.groupRoles) put('group-roles', `${a.groupId}|${a.roleId}|${a.workspaceId ?? ''}`, `${a.groupName} has role ${a.roleName}`, {});
    for (const a of x.groupWorkspaces) put('group-workspaces', `${a.groupId}|${a.workspaceId}`, `${a.groupName} can access ${a.workspaceName}`, { permissions: a.permissions }, '', a.workspaceId);
    return A;
}

// ---- diff engine ----------------------------------------------------------------------------------------------------

const isPlain = (v) => v && typeof v === 'object' && !Array.isArray(v);
const isRef   = (v) => isPlain(v) && v.id !== undefined && Object.keys(v).every((k) => ['id', 'title', 'link', 'type'].includes(k));
const label   = (v) => (isRef(v) ? (v.title ?? `#${v.id}`) : v);
const elKey   = (e) => (isPlain(e) ? (e.id ?? e.userId ?? e.name ?? null) : null);

function deepDiff(a, b, p, out) {
    if (a === undefined) a = null;
    if (b === undefined) b = null;
    if (isRef(a) && isRef(b)) { if (String(a.id) !== String(b.id)) out.push({ path: p, from: label(a), to: label(b) }); return; }
    if (isPlain(a) && isPlain(b)) { for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) deepDiff(a[k], b[k], p ? `${p}.${k}` : k, out); return; }
    if (Array.isArray(a) && Array.isArray(b)) {
        if (stable(a) === stable(b)) return;
        if ([...a, ...b].every((e) => e === null || typeof e !== 'object')) {
            const sa = new Set(a.map(String)), sb = new Set(b.map(String));
            const added = b.filter((e) => !sa.has(String(e))), removed = a.filter((e) => !sb.has(String(e)));
            if (added.length || removed.length) out.push({ path: p, added, removed });
            else out.push({ path: p, from: 'order', to: 'changed order' });
            return;
        }
        if ([...a, ...b].every((e) => elKey(e) !== null)) {
            const ma = new Map(a.map((e) => [String(elKey(e)), e])), mb = new Map(b.map((e) => [String(elKey(e)), e]));
            for (const k of [...new Set([...ma.keys(), ...mb.keys()])]) {
                const nm = (ma.get(k) || mb.get(k)); const tag = `${p}[${nm.title ?? nm.name ?? nm.label ?? k}]`;
                if (!ma.has(k)) out.push({ path: tag, from: null, to: 'added' }); else if (!mb.has(k)) out.push({ path: tag, from: 'present', to: 'removed' }); else deepDiff(ma.get(k), mb.get(k), tag, out);
            }
            // order of elements that exist on both sides
            const oa = a.map((e) => String(elKey(e))).filter((k) => mb.has(k)), ob = b.map((e) => String(elKey(e))).filter((k) => ma.has(k));
            if (oa.join() !== ob.join()) out.push({ path: `${p} (order)`, from: 'previous order', to: 'new order' });
            return;
        }
        out.push({ path: p, from: JSON.stringify(a), to: JSON.stringify(b) });
        return;
    }
    if (stable(a) !== stable(b)) out.push({ path: p, from: a, to: b });
}

// type of change of one difference, used to group changes (labels, sequence, validation, ...)
const CATEGORIES = ['Labels and descriptions', 'Sequence and layout', 'Validation', 'Visibility and editability', 'Data type and defaults', 'Permissions and access', 'Script source', 'Other'];
function classify(d) {
    const p = String(d.path || '');
    if (d.source || /^(source|version|codeHash)$/.test(p)) return 'Script source';
    if (/order|sequence|position|layout/i.test(p) || /^(section|sections|fields)$/.test(p) || d.to === 'changed order') return 'Sequence and layout';
    if (/valid|required|length|minimum|maximum|regex|mask|precision/i.test(p)) return 'Validation';
    if (/visib|editab|hidden|locked|readonly/i.test(p)) return 'Visibility and editability';
    if (/name|label|title|description|tooltip|help/i.test(p)) return 'Labels and descriptions';
    if (/permission|approver|role|group|escalat|access/i.test(p)) return 'Permissions and access';
    if (/type|default|picklist|unit|derived|formula|lookup|values/i.test(p)) return 'Data type and defaults';
    return 'Other';
}

// line diff with context; large inputs fall back to "replaced"
function lineDiff(aText, bText, context = 3, cap = 400) {
    const a = aText.split('\n'), b = bText.split('\n');
    let s = 0; while (s < a.length && s < b.length && a[s] === b[s]) s++;
    let ea = a.length, eb = b.length; while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
    const ma = a.slice(s, ea), mb = b.slice(s, eb);
    let ops = [];
    if (ma.length * mb.length > 4e6) ops = [...ma.map((l) => ['-', l]), ...mb.map((l) => ['+', l])];
    else {
        const L = Array.from({ length: ma.length + 1 }, () => new Uint32Array(mb.length + 1));
        for (let i = ma.length - 1; i >= 0; i--) for (let j = mb.length - 1; j >= 0; j--) L[i][j] = ma[i] === mb[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
        let i = 0, j = 0;
        while (i < ma.length && j < mb.length) { if (ma[i] === mb[j]) { ops.push([' ', ma[i]]); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) ops.push(['-', ma[i++]]); else ops.push(['+', mb[j++]]); }
        while (i < ma.length) ops.push(['-', ma[i++]]);
        while (j < mb.length) ops.push(['+', mb[j++]]);
    }
    const all = [...a.slice(Math.max(0, s - context), s).map((l) => [' ', l]), ...ops, ...a.slice(ea, ea + context).map((l) => [' ', l])];
    // keep only changed lines with context
    const keep = new Array(all.length).fill(false);
    all.forEach(([t], i) => { if (t !== ' ') for (let k = Math.max(0, i - context); k <= Math.min(all.length - 1, i + context); k++) keep[k] = true; });
    const lines = []; let gap = false;
    all.forEach(([t, l], i) => { if (keep[i]) { if (gap) lines.push(['…', '']); gap = false; lines.push([t, l]); } else gap = true; });
    return lines.length > cap ? [...lines.slice(0, cap), ['…', `${lines.length - cap} more lines`]] : lines;
}

// ---- comparison -----------------------------------------------------------------------------------------------------

function compareExtracts(dirA, dirB) {
    const xa = loadExtract(dirA), xb = loadExtract(dirB);
    const ea = entities(xa), eb = entities(xb);
    const scriptSource = (x, id) => { const s = x.scripts.find((y) => String(y.id) === String(id)); try { return s ? fs.readFileSync(path.join(x.dir, 'scripts', s.sourceFile), 'utf8') : ''; } catch { return ''; } };
    const scriptHash = (x) => new Map(x.scripts.map((s) => [String(s.id), s.codeHash]));
    const ha = scriptHash(xa), hb = scriptHash(xb);

    const areas = AREAS.map(([key, title]) => {
        const A = ea[key], B = eb[key], changes = [];
        for (const [k, b] of B) {
            if (!A.has(k)) { changes.push({ kind: 'added', key: k, name: b.name, context: b.context, workspaceId: b.wsId ?? undefined }); continue; }
            const a = A.get(k), details = [];
            const da = { ...a.data }, db = { ...b.data };
            deepDiff(da, db, '', details);
            if (key === 'scripts' && ha.get(k) !== hb.get(k)) details.push({ path: 'source', source: lineDiff(scriptSource(xa, k), scriptSource(xb, k)) });
            if (details.length) changes.push({ kind: 'changed', key: k, name: b.name, context: b.context || a.context, previousName: a.name !== b.name ? a.name : undefined, workspaceId: b.wsId ?? a.wsId ?? undefined, details: details.filter((d) => d.path !== 'codeHash').map((d) => ({ ...d, category: classify(d) })) });
        }
        for (const [k, a] of A) if (!B.has(k)) changes.push({ kind: 'removed', key: k, name: a.name, context: a.context, workspaceId: a.wsId ?? undefined });
        const order = { added: 0, changed: 1, removed: 2 };
        changes.sort((p, q) => String(p.context).localeCompare(String(q.context)) || order[p.kind] - order[q.kind] || String(p.name).localeCompare(String(q.name)));
        const count = (kd) => changes.filter((c) => c.kind === kd).length;
        return { key, title, added: count('added'), changed: count('changed'), removed: count('removed'), total: changes.length, entitiesBefore: A.size, entitiesAfter: B.size, changes };
    });
    const sum = (f) => areas.reduce((n, a) => n + a[f], 0);
    const info = (x) => ({ timestamp: path.basename(x.dir), title: x.manifest.title ?? null, extractedAt: x.manifest.extractedAt, tenantVersion: x.version.release ?? null, warnings: (x.manifest.warnings || []).length });
    return { tenant: xb.manifest.tenant || xa.manifest.tenant, generatedAt: new Date().toISOString(), from: info(xa), to: info(xb), limitations: xb.manifest.limitations || [], totals: { added: sum('added'), changed: sum('changed'), removed: sum('removed'), total: sum('total') }, areas };
}

// ---- HTML report ----------------------------------------------------------------------------------------------------

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const val = (v) => (v === null || v === undefined || v === '' ? '<span class="muted">empty</span>' : esc(typeof v === 'object' ? JSON.stringify(v) : String(v)).slice(0, 600));
const GLYPH = { added: '+', changed: '~', removed: '−' };
const KIND  = { added: 'Added', changed: 'Changed', removed: 'Removed' };

function detailHtml(d) {
    if (d.source) return `<tr><td>${esc(d.path)}</td><td colspan="2"><pre class="diff">${d.source.map(([t, l]) => `<span class="${t === '+' ? 'ln-add' : t === '-' ? 'ln-rem' : 'ln-ctx'}">${esc(t === '…' ? '… ' + l : t + ' ' + l)}</span>`).join('\n')}</pre></td></tr>`;
    if (d.added || d.removed) {
        return `<tr><td>${esc(d.path)}</td><td colspan="2">${(d.removed || []).map((x) => `<span class="chip rem">− ${esc(x)}</span>`).join(' ')} ${(d.added || []).map((x) => `<span class="chip add">+ ${esc(x)}</span>`).join(' ')}</td></tr>`;
    }
    return `<tr><td>${esc(d.path)}</td><td class="before">${val(d.from)}</td><td class="after">${val(d.to)}</td></tr>`;
}

function chart(areas) {
    const rows = areas.filter((a) => a.total > 0), max = Math.max(1, ...rows.map((a) => a.total));
    if (!rows.length) return '';
    const h = rows.length * 28 + 8, bw = 420;
    let svg = `<svg viewBox="0 0 760 ${h}" role="img" aria-label="Changes per area" class="chart">`;
    rows.forEach((a, i) => {
        const y = i * 28 + 4; let x = 250;
        svg += `<text x="244" y="${y + 14}" text-anchor="end" class="lbl">${esc(a.title)}</text>`;
        for (const k of ['added', 'changed', 'removed']) { const w = (a[k] / max) * bw; if (w > 0) { svg += `<rect x="${x}" y="${y}" width="${Math.max(w, 2)}" height="20" rx="2" class="bar ${k}"><title>${KIND[k]}: ${a[k]}</title></rect>`; x += Math.max(w, 2) + 1; } }
        svg += `<text x="${x + 6}" y="${y + 14}" class="num">${a.total}</text>`;
    });
    return svg + '</svg>';
}

function renderHtml(r) {
    const t = r.totals, ver = (r.from.tenantVersion || r.to.tenantVersion) && r.from.tenantVersion !== r.to.tenantVersion;
    const tiles = [['added', t.added], ['changed', t.changed], ['removed', t.removed]].map(([k, n]) => `<div class="tile ${k}"><div class="n">${GLYPH[k]} ${n}</div><div>${KIND[k]}</div></div>`).join('');
    const toc = r.areas.map((a) => `<li class="${a.total ? '' : 'muted'}">${a.total ? `<a href="#${a.key}">${esc(a.title)}</a>` : esc(a.title)} <span class="muted">${a.total ? `${a.added ? '+' + a.added + ' ' : ''}${a.changed ? '~' + a.changed + ' ' : ''}${a.removed ? '−' + a.removed : ''}` : 'no changes'}</span></li>`).join('');
    const sections = r.areas.filter((a) => a.total).map((a) => {
        let ctx = null, body = '';
        for (const c of a.changes) {
            if (c.context !== ctx) { ctx = c.context; if (ctx) body += `<h4>${esc(ctx)}</h4>`; }
            const head = `<span class="badge ${c.kind}">${GLYPH[c.kind]} ${KIND[c.kind]}</span> <strong>${esc(c.name)}</strong>${c.previousName ? ` <span class="muted">(was ${esc(c.previousName)})</span>` : ''}`;
            body += c.details && c.details.length
                ? `<details class="chg"><summary>${head} <span class="muted">${c.details.length} ${c.details.length === 1 ? 'difference' : 'differences'}</span></summary><table><tr><th>Property</th><th>Before</th><th>After</th></tr>${c.details.map(detailHtml).join('')}</table></details>`
                : `<div class="chg">${head}</div>`;
        }
        return `<section id="${a.key}"><h2>${esc(a.title)} <span class="muted">${a.total}</span></h2>${body}</section>`;
    }).join('');
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Tenant configuration changes: ${esc(r.tenant)}</title>
<style>
:root{--bg:#fff;--fg:#1f2328;--mut:#656d76;--line:#d0d7de;--card:#f6f8fa;--add:#0f7b6c;--chg:#9a6700;--rem:#c4314b;--addbg:#e3f5f1;--chgbg:#fff3d6;--rembg:#fde8ec}
@media(prefers-color-scheme:dark){:root{--bg:#0d1117;--fg:#e6edf3;--mut:#8b949e;--line:#30363d;--card:#161b22;--add:#3fc1ac;--chg:#e3b341;--rem:#ff7b8e;--addbg:#0f2d28;--chgbg:#33290d;--rembg:#3a141c}}
body{font:14px/1.5 -apple-system,Segoe UI,Helvetica,Arial,sans-serif;background:var(--bg);color:var(--fg);max-width:1100px;margin:0 auto;padding:24px}
h1{margin:0 0 4px}h2{margin-top:36px;border-bottom:1px solid var(--line);padding-bottom:4px}h4{margin:18px 0 6px;color:var(--mut)}.muted{color:var(--mut);font-weight:400}
.meta{color:var(--mut);margin-bottom:16px}.tiles{display:flex;gap:12px;margin:16px 0}.tile{flex:1;border-radius:8px;padding:12px 16px;border:1px solid var(--line)}.tile .n{font-size:28px;font-weight:600}
.tile.added{background:var(--addbg);color:var(--add)}.tile.changed{background:var(--chgbg);color:var(--chg)}.tile.removed{background:var(--rembg);color:var(--rem)}
.chart{width:100%;max-width:760px}.chart .lbl,.chart .num{font-size:12px;fill:var(--fg)}.bar.added{fill:var(--add)}.bar.changed{fill:var(--chg)}.bar.removed{fill:var(--rem)}
.badge{display:inline-block;padding:0 8px;border-radius:10px;font-size:12px;font-weight:600;margin-right:6px}.badge.added{background:var(--addbg);color:var(--add)}.badge.changed{background:var(--chgbg);color:var(--chg)}.badge.removed{background:var(--rembg);color:var(--rem)}
.chg{padding:4px 8px;border-left:3px solid var(--line);margin:4px 0;background:var(--card);border-radius:0 4px 4px 0}summary{cursor:pointer}
table{border-collapse:collapse;width:100%;margin:8px 0}th,td{text-align:left;vertical-align:top;border-bottom:1px solid var(--line);padding:4px 8px;word-break:break-word}th{color:var(--mut);font-weight:500}
td.before{background:var(--rembg)}td.after{background:var(--addbg)}.chip{display:inline-block;padding:0 6px;border-radius:4px;margin:1px 2px}.chip.add{background:var(--addbg);color:var(--add)}.chip.rem{background:var(--rembg);color:var(--rem)}
pre.diff{margin:0;overflow:auto;font:12px/1.4 ui-monospace,Menlo,monospace;white-space:pre}.ln-add{background:var(--addbg);display:block}.ln-rem{background:var(--rembg);display:block}.ln-ctx{display:block;color:var(--mut)}
ul.toc{columns:2;list-style:none;padding:0}.note{background:var(--chgbg);color:var(--chg);padding:8px 12px;border-radius:6px;margin:12px 0}a{color:inherit}
</style></head><body>
<h1>Tenant configuration changes</h1>
<div class="meta">Tenant <strong>${esc(r.tenant)}</strong> · from ${esc(r.from.title ? r.from.title + ' ' : '')}${esc(r.from.timestamp)}${r.from.tenantVersion ? ` (version ${esc(r.from.tenantVersion)})` : ''} to ${esc(r.to.title ? r.to.title + ' ' : '')}${esc(r.to.timestamp)}${r.to.tenantVersion ? ` (version ${esc(r.to.tenantVersion)})` : ''} · report created ${esc(r.generatedAt)}</div>
${ver ? `<div class="note">The tenant software version changed from ${esc(r.from.tenantVersion)} to ${esc(r.to.tenantVersion)}. Some differences may result from the update.</div>` : ''}
<div class="tiles">${tiles}</div>
${t.total ? `<h2>Changes per area</h2>${chart(r.areas)}<p class="muted">+ added, ~ changed, − removed</p>` : '<p><strong>No configuration differences found between these two extracts.</strong></p>'}
<h2>Areas</h2><ul class="toc">${toc}</ul>
${r.limitations.length ? `<p class="muted">Limitations: ${r.limitations.map(esc).join(' ')}</p>` : ''}
${sections}
</body></html>`;
}

// ---- entry point ----------------------------------------------------------------------------------------------------

// from / to: extract timestamps; defaults to the two most recent extracts ("previous" and "latest" are accepted as well)
function run({ from, to } = {}) {
    const tenant = config.load().tenant, all = extract.listExtracts(tenant);
    const pick = (v) => (v === 'latest' ? all[all.length - 1] : v === 'previous' ? all[all.length - 2] : all.find((e) => e.timestamp === v));
    const b = to ? pick(to) : all[all.length - 1];
    const a = from ? pick(from) : (b ? all[all.indexOf(b) - 1] : undefined);
    if (!a || !b) throw Object.assign(new Error(all.length < 2 && !(from && to) ? 'At least two extracts are needed to compare' : `Extract not found (available: ${all.map((e) => e.timestamp).join(', ')})`), { status: 400 });
    if (a.timestamp === b.timestamp) throw Object.assign(new Error('Choose two different extracts'), { status: 400 });
    const report = compareExtracts(a.dir, b.dir);
    const reports = path.join(extract.tenantRoot(tenant), '_reports');
    fs.mkdirSync(reports, { recursive: true });
    const base = path.join(reports, `${a.timestamp}__${b.timestamp}`);
    fs.writeFileSync(base + '.json', JSON.stringify(report, null, 2) + '\n');
    fs.writeFileSync(base + '.html', renderHtml(report));
    return { tenant: report.tenant, from: report.from, to: report.to, totals: report.totals, areas: report.areas.filter((x) => x.total).map(({ key, title, added, changed, removed, total, changes }) => ({ key, title, added, changed, removed, total, examples: changes.slice(0, 8).map((c) => `${c.kind}: ${c.context ? c.context + ' › ' : ''}${c.name}`) })), unchangedAreas: report.areas.filter((x) => !x.total).map((x) => x.title), limitations: report.limitations, htmlReport: base + '.html', jsonReport: base + '.json' };
}

module.exports = { run, compareExtracts, renderHtml, lineDiff, deepDiff, classify, CATEGORIES };
