// Excel export of one tenant extract (similar to the classic "Tenant Documentation" workbook, extended with scripts usage, assignments, picklists and logs).
const fs      = require('fs');
const path    = require('path');
const ExcelJS = require('exceljs');
const config  = require('./config');
const extract = require('./tenantextract');
const explorer = require('./tenantexplorer');

const str = (v) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : v);

function sheet(wb, name, columns, rows, { rotateHeader = false } = {}) {
    const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = columns.map(([header, key, width]) => ({ header, key, width: width || Math.min(60, Math.max(10, String(header).length + 4)) }));
    ws.addRows(rows);
    const head = ws.getRow(1);
    head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2F3B4C' } };
    head.alignment = { vertical: 'bottom', horizontal: 'left', textRotation: rotateHeader ? 90 : 0, wrapText: !rotateHeader };
    if (rotateHeader) head.height = 170;
    if (rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
    return ws;
}

async function build(timestamp, outFile) {
    const m = explorer.loadModel(timestamp), logs = explorer.loadLogs(timestamp);
    const wb = new ExcelJS.Workbook();
    wb.creator = 'plm-assistant'; wb.created = new Date();
    const wsName = new Map(m.workspaces.map((w) => [w.id, w.name]));
    const scriptName = new Map(m.scripts.map((s) => [s.id, s.uniqueName]));
    const usedIn = new Map();
    for (const u of m.usage.usages) { if (!usedIn.has(u.scriptId)) usedIn.set(u.scriptId, new Set()); usedIn.get(u.scriptId).add(u.workspaceName); }
    const usedBy = new Map();
    for (const d of m.deps) { if (!usedBy.has(d.dependsOnId)) usedBy.set(d.dependsOnId, []); usedBy.get(d.dependsOnId).push(d.scriptName); }

    // overview
    const ov = [['Tenant', m.manifest.tenant], ['Extract', timestamp], ['Extracted at', m.manifest.extractedAt], ['Tenant software version', m.version.release], ['Build date', m.version.buildDate], ['Source revision', m.version.sourceRevision], ...Object.entries(m.manifest.counts || {}).map(([k, v]) => ['Count: ' + k, v]), ...(m.manifest.limitations || []).map((l) => ['Limitation', l])];
    sheet(wb, 'Overview', [['Property', 'k', 34], ['Value', 'v', 80]], ov.map(([k, v]) => ({ k, v: str(v) })));

    sheet(wb, 'Menu categories', [['Category', 'c', 30], ['Order', 'o', 8], ['Workspace ID', 'id', 12], ['Workspace', 'n', 40], ['Workspace order', 'wo', 14]],
        m.categories.flatMap((c) => c.workspaces.map((w) => ({ c: c.name, o: c.displayOrder, id: w.id, n: w.name, wo: w.displayOrder }))));

    const fieldRows = [];
    for (const w of m.workspaces) {
        for (const f of w.fields) fieldRows.push({ wid: w.id, ws: w.name, cat: w.category?.name, view: 'Details', sec: f.section, id: f.id, name: f.name, type: f.type, edit: f.editability, vis: f.visibility, comp: f.formulaField ? 'yes' : '', pick: f.picklist, def: str(f.defaultValue), len: f.fieldLength, val: Array.isArray(f.validators) && f.validators.length ? f.validators.map((v) => v.validatorName).join(', ') : '' });
        for (const f of w.gridFields) fieldRows.push({ wid: w.id, ws: w.name, cat: w.category?.name, view: 'Grid', sec: '', id: f.id, name: f.name, type: f.type, edit: f.editability, vis: f.visibility, comp: f.formulaField ? 'yes' : '', pick: f.picklist, def: str(f.defaultValue), len: f.fieldLength, val: '' });
        for (const v of w.bomViews) for (const f of v.fields) fieldRows.push({ wid: w.id, ws: w.name, cat: w.category?.name, view: 'BOM: ' + v.name, sec: '', id: f.id, name: f.name, type: f.type, edit: f.editability, vis: f.visibility, comp: f.formulaField ? 'yes' : '', pick: f.picklist, def: str(f.defaultValue), len: f.fieldLength, val: '' });
    }
    sheet(wb, 'Workspaces', [['Workspace ID', 'wid', 10], ['Workspace', 'ws', 30], ['Menu category', 'cat', 24], ['View', 'view', 14], ['Section', 'sec', 26], ['Field ID', 'id', 30], ['Field name', 'name', 30], ['Type', 'type', 18], ['Editability', 'edit', 12], ['Visibility', 'vis', 12], ['Computed', 'comp', 10], ['Picklist', 'pick', 34], ['Default', 'def', 16], ['Length', 'len', 8], ['Validators', 'val', 24]], fieldRows);
    sheet(wb, 'Computed fields', [['Workspace ID', 'workspaceId', 10], ['Workspace', 'workspaceName', 30], ['View', 'view', 12], ['Section', 'section', 26], ['Field ID', 'fieldId', 30], ['Field name', 'fieldName', 30], ['Type', 'type', 18], ['Editability', 'editability', 12], ['Formula', 'f', 40]], m.computed.map((c) => ({ ...c, f: 'not available via REST API' })));
    sheet(wb, 'Tabs', [['Workspace ID', 'wid', 10], ['Workspace', 'ws', 30], ['Order', 'o', 8], ['Tab', 'key', 26], ['Custom name', 'name', 26], ['View ID', 'v', 8], ['Technical name', 't', 26]], m.workspaces.flatMap((w) => w.tabs.map((t) => ({ wid: w.id, ws: w.name, o: t.displayOrder, key: t.key, name: t.name, v: t.viewId, t: t.workspaceTabName }))));
    sheet(wb, 'Relationships', [['Workspace', 'workspaceName', 32], ['Type', 'type', 16], ['Related workspace', 'relatedWorkspaceName', 32]], m.relations);
    sheet(wb, 'Workflow states', [['Workspace ID', 'wid', 10], ['Workspace', 'ws', 30], ['State ID', 'id', 8], ['State', 'name', 28], ['Label', 'l', 20], ['Locked', 'lo', 8], ['Hidden', 'h', 8], ['Managed', 'ma', 9], ['Description', 'd', 40]], m.workspaces.flatMap((w) => w.states.map((s) => ({ wid: w.id, ws: w.name, id: s.id, name: s.name, l: s.customLabel, lo: s.locked ? 'yes' : '', h: s.hidden ? 'yes' : '', ma: s.managed ? 'yes' : '', d: s.description }))));
    sheet(wb, 'Workflow transitions', [['Workspace ID', 'wid', 10], ['Workspace', 'ws', 30], ['Transition ID', 'id', 10], ['Transition', 'name', 28], ['From state', 'from', 24], ['To state', 'to', 24], ['Permission', 'perm', 24], ['Comments', 'com', 12], ['Action script', 'act', 32], ['Other scripts', 'oth', 32], ['Approvers', 'app', 30], ['Send email', 'em', 9]],
        m.workspaces.flatMap((w) => w.transitions.map((t) => ({
            wid: w.id, ws: w.name, id: t.id, name: t.name, from: t.fromState?.title ?? '(start)', to: t.toState?.title ?? '', perm: t.permission?.title, com: t.comments, act: t.actionScript?.title,
            oth: Object.entries(t).filter(([k, v]) => /script/i.test(k) && k !== 'actionScript' && v && v.title).map(([k, v]) => `${k}: ${v.title}`).join('; '), app: Array.isArray(t.approvers) ? t.approvers.map((a) => a.title || a.id).join(', ') : '', em: t.sendEmail ? 'yes' : ''
        }))));
    sheet(wb, 'Scripts', [['Script ID', 'id', 9], ['Name', 'uniqueName', 40], ['Type', 'scriptType', 12], ['Version', 'version', 8], ['Lines', 'codeLines', 8], ['Description', 'displayName', 40], ['Depends on', 'dep', 40], ['Used by scripts', 'by', 40], ['Used in workspaces', 'in', 50], ['Source file', 'sourceFile', 40]],
        m.scripts.map((s) => ({ ...s, dep: s.dependsOn.map((d) => d.title).join(', '), by: (usedBy.get(s.id) || []).join(', '), in: [...(usedIn.get(s.id) || [])].join(', ') })));
    sheet(wb, 'Script usage', [['Script ID', 'scriptId', 9], ['Script', 'scriptName', 40], ['Type', 'scriptType', 12], ['Workspace', 'workspaceName', 30], ['Used as', 'via', 12], ['Detail', 'detail', 20], ['Transition', 'transitionName', 28], ['From state', 'fromState', 22], ['To state', 'toState', 22]], m.usage.usages);
    sheet(wb, 'Script dependencies', [['Script ID', 'scriptId', 9], ['Script', 'scriptName', 40], ['Library ID', 'dependsOnId', 9], ['Depends on library', 'dependsOnName', 40]], m.deps);

    sheet(wb, 'Picklists', [['Picklist ID', 'id', 44], ['Name', 'name', 36], ['Type', 't', 18], ['Values', 'n', 8], ['Workspace', 'ws', 30]], m.picklists.map((p) => ({ id: p.id, name: p.name, t: p.workspaceId != null ? 'Workspace-based' : 'Custom', n: p.values ? p.values.length : '', ws: wsName.get(p.workspaceId) || '' })));
    sheet(wb, 'Picklist values', [['Picklist ID', 'id', 44], ['Picklist', 'name', 36], ['Value ID', 'vid', 9], ['Value', 'label', 44]], m.picklists.flatMap((p) => (p.values || []).map((v) => ({ id: p.id, name: p.name, vid: v.id, label: v.label }))));

    sheet(wb, 'Users', [['User ID', 'userId', 34], ['Name', 'displayName', 28], ['Email', 'email', 34], ['Active', 'active', 8], ['License', 'licenseType', 14], ['Title', 'title', 24], ['Organization', 'organization', 24], ['Tenant admin', 'tenantAdmin', 12], ['Groups', 'g', 60]],
        m.users.map((u) => ({ ...u, tenantAdmin: u.tenantAdmin ? 'yes' : '', g: m.userGroups.filter((a) => a.userId === u.userId).map((a) => a.groupName).join(', ') })));
    sheet(wb, 'Groups', [['Group ID', 'id', 9], ['Name', 'shortName', 30], ['Description', 'longName', 50], ['System managed', 's', 14], ['Users', 'u', 8], ['Roles', 'r', 8], ['Workspaces', 'w', 11]],
        m.groups.map((g) => ({ ...g, s: g.isSystemManaged ? 'yes' : '', u: m.userGroups.filter((a) => a.groupId === g.id).length, r: m.groupRoles.filter((a) => a.groupId === g.id).length, w: m.groupWorkspaces.filter((a) => a.groupId === g.id).length })));
    sheet(wb, 'Roles', [['Role ID', 'id', 9], ['Name', 'shortName', 36], ['Description', 'longName', 50], ['Workspace', 'ws', 28], ['System managed', 's', 14], ['Permissions', 'n', 11], ['Groups', 'g', 50]],
        m.roles.map((r) => ({ ...r, ws: wsName.get(r.workspaceId) || '', s: r.isSystemManaged ? 'yes' : '', n: r.permissions.length, g: [...new Set(m.groupRoles.filter((a) => a.roleId === r.id).map((a) => a.groupName))].join(', ') })));
    sheet(wb, 'User-group assignments', [['User', 'userId', 34], ['Group ID', 'groupId', 9], ['Group', 'groupName', 32]], m.userGroups);
    sheet(wb, 'Group-role assignments', [['Group ID', 'groupId', 9], ['Group', 'groupName', 32], ['Role ID', 'roleId', 9], ['Role', 'roleName', 36], ['Workspace', 'ws', 28]], m.groupRoles.map((a) => ({ ...a, ws: wsName.get(a.workspaceId) || '' })));
    sheet(wb, 'Group workspace access', [['Group ID', 'groupId', 9], ['Group', 'groupName', 32], ['Workspace ID', 'workspaceId', 10], ['Workspace', 'workspaceName', 32], ['Permissions', 'p', 30]], m.groupWorkspaces.map((a) => ({ ...a, p: a.permissions.join(', ') })));

    // permission matrix: roles x permissions
    const perms = [...m.permissions].sort((a, b) => String(a.groupName).localeCompare(String(b.groupName)) || String(a.title).localeCompare(String(b.title)));
    const sec = sheet(wb, 'Security matrix', [['Role', 'role', 36], ['Workspace', 'ws', 24], ...perms.map((p) => [`${p.groupName}: ${p.title}`, p.name, 4])], m.roles.map((r) => { const row = { role: r.shortName, ws: wsName.get(r.workspaceId) || '' }; const set = new Set(r.permissions); for (const p of perms) if (set.has(p.name)) row[p.name] = 'x'; return row; }), { rotateHeader: true });
    sec.views = [{ state: 'frozen', xSplit: 2, ySplit: 1 }];
    sec.eachRow((row, i) => { if (i > 1) row.eachCell((c, col) => { if (col > 2) c.alignment = { horizontal: 'center' }; }); });

    sheet(wb, 'System log', [['Time (UTC)', 'timestamp', 24], ['Action', 'action', 22], ['User', 'user', 26], ['Invoker', 'invoker', 10], ['Workspace ID', 'wid', 10], ['Item', 'item', 40], ['Description', 'description', 50], ['Details', 'details', 60]],
        logs.system.map((e) => ({ ...e, user: e.user?.name, wid: e.item?.workspaceId, item: e.item?.title, details: (e.details || []).map((d) => `${d.field}: ${str(d.oldValue)} -> ${str(d.newValue)}`).join('; ') })));
    sheet(wb, 'Setup log', [['Time (UTC)', 'timestamp', 24], ['Action', 'action', 22], ['User', 'user', 26], ['Area', 'area', 36], ['Details', 'details', 90]],
        logs.setup.map((e) => ({ ...e, user: e.user?.name, details: (e.details || []).map((d) => d.description).join('\n') })));

    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    await wb.xlsx.writeFile(outFile);
    return outFile;
}

// into: 'exports' (default, tenant-extracts/<tenant>/_exports/) or 'extract' (inside the folder of the extract itself)
async function exportExcel(timestamp, into = 'exports') {
    const tenant = config.load().tenant, e = explorer.find(timestamp);
    const file = into === 'extract' ? path.join(e.dir, `${tenant} ${timestamp}.xlsx`) : path.join(extract.tenantRoot(tenant), '_exports', `${tenant} ${timestamp}.xlsx`);
    await build(timestamp, file);
    return file;
}

module.exports = { exportExcel };
