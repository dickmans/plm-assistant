// Read access to stored tenant extracts for the explorer UI and the Excel export (all local files, no tenant calls).
const fs      = require('fs');
const path    = require('path');
const config  = require('./config');
const extract = require('./tenantextract');

const readJson = (dir, rel, fallback) => { try { return JSON.parse(fs.readFileSync(path.join(dir, rel), 'utf8')); } catch { return fallback; } };
const cache = new Map();   // extract folders never change once written

function find(timestamp, tenant = config.load().tenant) {
    if (!extract.STAMP_RE.test(String(timestamp || ''))) throw Object.assign(new Error('Invalid extract timestamp'), { status: 400 });
    const e = extract.listExtracts(tenant).find((x) => x.timestamp === timestamp);
    if (!e) throw Object.assign(new Error(`Extract ${timestamp} not found`), { status: 404 });
    return e;
}

// complete configuration of one extract as one object (scripts without source, loaded on demand)
function loadModel(timestamp) {
    const e = find(timestamp);
    if (cache.has(e.dir)) return cache.get(e.dir);
    const wsRoot = path.join(e.dir, 'workspaces');
    const workspaces = (fs.existsSync(wsRoot) ? fs.readdirSync(wsRoot).sort() : []).map((d) => {
        const rel = (f, fb) => readJson(e.dir, `workspaces/${d}/${f}`, fb);
        return { ...rel('workspace.json', {}), dir: d, tabs: rel('tabs.json', []), sections: rel('sections.json', []), fields: rel('fields.json', []), gridFields: rel('grid-fields.json', []), bomViews: rel('bom-views.json', []), states: rel('workflow-states.json', []), transitions: rel('workflow-transitions.json', []), scripts: rel('scripts.json', []) };
    });
    const m = {
        timestamp, manifest: readJson(e.dir, 'manifest.json', {}), version: readJson(e.dir, 'version.json', {}), settings: readJson(e.dir, 'general-settings.json', []),
        categories: readJson(e.dir, 'menu-categories.json', []), workspaces, relations: readJson(e.dir, 'workspace-relationships.json', []), computed: readJson(e.dir, 'computed-fields.json', []),
        permissions: readJson(e.dir, 'permissions.json', []), picklists: readJson(e.dir, 'picklists.json', []), users: readJson(e.dir, 'users.json', []), groups: readJson(e.dir, 'groups.json', []),
        roles: readJson(e.dir, 'roles.json', []), userGroups: readJson(e.dir, 'assignments/user-groups.json', []), groupRoles: readJson(e.dir, 'assignments/group-roles.json', []),
        groupWorkspaces: readJson(e.dir, 'assignments/group-workspaces.json', []), scripts: readJson(e.dir, 'scripts/index.json', []),
        usage: readJson(e.dir, 'scripts/usage.json', { usages: [], unused: [] }), deps: readJson(e.dir, 'scripts/dependencies.json', [])
    };
    cache.set(e.dir, m);
    return m;
}

function scriptSource(timestamp, id) {
    const e = find(timestamp);
    const s = readJson(e.dir, 'scripts/index.json', []).find((x) => String(x.id) === String(id));
    if (!s) throw Object.assign(new Error('Script not found'), { status: 404 });
    return fs.readFileSync(path.join(e.dir, 'scripts', s.sourceFile), 'utf8');
}

// system and setup log entries of all extracts up to (and including) the given one; every extract stores only the entries since its predecessor
function loadLogs(timestamp) {
    const all = extract.listExtracts(config.load().tenant);
    const upTo = all.filter((x) => x.timestamp <= find(timestamp).timestamp);
    const out = { system: [], setup: [], extracts: upTo.map((x) => ({ timestamp: x.timestamp, extractedAt: x.extractedAt, tenantVersion: x.tenantVersion })) };
    for (const x of upTo) {
        for (const e of readJson(x.dir, 'logs/system-log.json', [])) out.system.push(e);
        for (const e of readJson(x.dir, 'logs/setup-log.json', [])) out.setup.push(e);
    }
    const byTime = (a, b) => a.timestamp.localeCompare(b.timestamp);
    out.system.sort(byTime); out.setup.sort(byTime);
    out.firstLogged = { system: out.system[0]?.timestamp ?? null, setup: out.setup[0]?.timestamp ?? null };
    return out;
}

module.exports = { find, loadModel, loadLogs, scriptSource };
