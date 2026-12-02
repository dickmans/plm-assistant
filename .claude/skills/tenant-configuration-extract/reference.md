# Tenant configuration extract: reference

## Folder layout
```
tenant-extracts/<tenant>/<YYYY-MM-DDTHH-MM-SSZ>[ <Title-slug>]/      one folder per extract (UTC); the optional title (manifest.title) comes after the date
  manifest.json                 tenant, time, tenant version, counts, limitations, warnings
  version.json                  release, build date, source revision (from /version.txt)
  general-settings.json         tenant general settings (revision control, BOM, descriptor formatting, ...)
  menu-categories.json          main menu categories with their workspaces in order
  workspaces.json               index of all workspaces
  workspace-relationships.json  related workspaces per workspace (relationships, bom, managed items, project tab)
  computed-fields.json          every computed field (details, grid and BOM views), formula text not available
  permissions.json              catalogue of all permissions
  picklists.json                custom picklists with values; workspace-based picklists as definition only
  logs/system-log.json          system log entries since the previous extract (UTC, oldest first)
  logs/setup-log.json           setup log entries since the previous extract
  users.json  groups.json  roles.json              roles hold their permission names
  assignments/user-groups.json  group-roles.json  group-workspaces.json
  scripts/index.json            all scripts: type, version, dependsOn, code hash
  scripts/source/<id>-<name>.js one source file per script
  scripts/usage.json            which script is used where (workspace script or workflow transition) plus unused scripts
  scripts/dependencies.json     script to library script dependencies
  workspaces/<id>-<systemName>/ workspace.json, tabs.json, sections.json, fields.json, grid-fields.json, bom-views.json,
                                workflow-states.json, workflow-transitions.json, scripts.json
tenant-extracts/<tenant>/_reports/<from>__<to>.html and .json     comparison reports
tenant-extracts/<tenant>/_exports/<tenant> <timestamp>.xlsx          Excel exports
```
Override the root folder with the environment variable `TENANT_EXTRACT_DIR`.

## Requirement to API mapping
| Content | API |
|---|---|
| Software version | `GET /version.txt` (`current-branch` is the release) |
| General settings | `GET /api/v3/tenants/{TENANT}/general-settings` |
| Workspaces, main menu categories | `GET /api/v3/workspaces`, `/workspaces/{id}` (category with icon and order) |
| Tabs | `GET /workspaces/{id}/tabs` |
| Sections and fields | `GET /workspaces/{id}/sections`, `/sections/{sid}`, `/fields?limit=1000` |
| Computed fields | `formulaField` flag of fields, grid columns (`/views/13/fields`) and BOM view columns (`/views/5/viewdef/{id}/fields`) |
| Workflow | `GET /workspaces/{id}/workflows/1/states` and `/transitions` |
| Scripts and sources | `GET /api/v3/scripts`, `/scripts/{id}` (code, dependsOn) |
| Script usage | `GET /workspaces/{id}/scripts` plus script references in workflow transitions |
| Relationships | `GET /workspaces/{id}/views/{10,200,100,16}/related-workspaces` |
| Picklists | `GET /api/rest/v1/setups/picklists`, `/setups/picklists/{id}` (values of custom picklists) |
| System and setup log | `GET /api/v3/tenants/{TENANT}/system-logs` and `/setup-logs`, newest first, only entries newer than the previous extract |
| Users, groups, roles | `GET /users`, `/users/{id}`, `/groups`, `/roles`, `/permissions` |
| Assignments | `GET /groups/{id}/users`, `/groups/{id}/roles`, `/groups/{id}/workspaces` |

## Deliberately left out
Volatile or personal data: last login and access times, alerts, addresses and phone numbers, workflow diagram coordinates and sizes, URNs, the permissions of the extracting user.

## Limitations
- Computed field formula text is not returned by the REST API.
- Data of items (records) is not part of the extract, only configuration.
- Values of workspace-based picklists ("[WS] ...") are items and not extracted.
- Print views, views other than tabs, grid and BOM, and report definitions are not extracted yet.
- Log entries: field values are cut at 500 characters. The tenant may trim old log entries, so the log history can start later than the tenant.
