# plm-assistant

AI-driven utilities for maintaining an Autodesk Fusion Manage tenant for demo and testing purposes, built as Claude Code skills on top of a small local Express server. The skills do the reasoning and the dialog with you. The server handles the APS login and all tenant calls. Run the utilities as is or extend this set of skills to better meet your needs.

## Setup
1. Create an APS app at https://aps.autodesk.com (type "Desktop, Mobile, Single-Page App", callback `http://localhost:8090/callback`) and whitelist its Client ID in the tenant's General Settings. Login uses PKCE, so no secret is needed.
2. Install node.js
3. Run `npm install` in a terminal from the downloaded folder
3. In Claude Code, from this folder run the skill **setup**. It shows the current connection if there is one, asks for tenant name and Client ID, starts the server and guides the login.

### Impersonation (optional)
Demo stories with several people (closed-loop change management, requirements) can perform workflow steps as other users. This needs a second app of type "Server-to-Server App", whitelisted in the tenant, with its Client ID and secret saved through the **setup** skill. Without it, every action runs as the logged-in user. The secret is stored only in `config/tenant.json`, is never returned by any endpoint and can be overridden with `APS_SSA_CLIENT_ID` and `APS_SSA_CLIENT_SECRET`. Saving the credentials does not test them. The story runs verify impersonation before they write.

## Utilities
| Skill | Purpose |
|---|---|
| demo-data-closed-loop-change-management | Connected quality-to-change story for one component (Quality Inspection Plan, Quality Inspection, Non Conformance, CAPA, Change Request, Change Order, Change Tasks): scenario variants, generated evidence images, story-specific task plan, optional stop point for live demos |
| demo-data-ppm | Create Product Categories, Product Lines and Products matching a customer's website |
| demo-data-requirements | Requirement Specification for a product and industry: 2 to 4 level requirements structure with assessment and validation data, optional partial approvals, validations (with results, repetitions and some left in progress) and Implemented By links to the engineering BOM; always connects the top level requirement to the product |
| demo-data-sources | Add sources (suppliers, manufacturer and supplier part numbers, quotes) to the Sourcing tab of items a manufacturer would purchase. Asks for workspace (default Items / 57) and selection conditions, judges each item, researches real sources or invents fictitious ones, and only touches items without sources |
| setup | Tenant name, Client ID, optional Server-to-Server app, login |
| tenant-configuration-extract | Read-only extract of the full tenant configuration (workspaces, tabs, fields, computed fields, scripts and sources, script usage and dependencies, workflows, users, groups, roles and assignments, main menu, relationships, general settings, software version) into a timestamped folder of JSON files; keeps the history and can start the comparison with the previous extract |
| tenant-configuration-comparison | Compares two stored extracts and summarizes added, changed and removed configuration per area visually (chat summary and HTML report with script source diffs) |
| tenant-configuration-explorer | Opens an interactive explorer for the stored extracts (workspaces and fields, relationship graph, workflow diagrams, scripts and dependencies, groups, roles and permission matrix, picklists, activity timeline of the system and setup logs, changes between extracts) and exports an extract to Excel |
| update-empty-user-selections | Set the logged-in user in empty Coordinator (Change Approval Templates), Approver (Products) and Users Team (Engineering Project Templates) picklists; existing values are never overwritten |
| update-timelines | Shift outdated dates of projects, changes, supplier packages, ideas, inspections and audits by whole weeks so the earliest pending activity falls in this or the previous week and durations stay intact |
| daily-digest | Daily mail per user from My Outstanding Work: new tasks of the past 24 hours, still pending tasks, follow-ups on tasks that left the list, and .ics files for new tasks with a due date (dry run only, mails are written to files) |

### Product Portfolio demo data
The skill reads the customer's website and writes a plan (Product Categories, Product Lines and Products with name, description, image and optional extra fields) in their own hierarchy. You review the mapping of the tenant's workspaces and fields and the plan before anything is written. The server then creates the records, matched by name, so re-running skips existing records instead of duplicating them. Logos and product photos belong to the customer and are for demo use only. See `.claude/skills/demo-data-ppm/`.

### Closed-Loop Change Management demo data
The skill writes a story (field values, comments, measurements) from the component and the customer industry. The server executes it with the real workflow transitions, because the links between the records are set by workflow scripts. See `.claude/skills/demo-data-closed-loop-change-management/`. Restart `npm start` after pulling this utility.

### Requirements demo data
The skill writes a story (specification, requirements tree, approvals, validations) from the product and the industry. The server executes it with the real workflow transitions, in an order that avoids editing released requirements. See `.claude/skills/demo-data-requirements/`. Restart `npm start` after pulling this utility.

### Tenant configuration extract and comparison
The extract skill reads the configuration through the REST API (read-only) and stores it in `tenant-extracts/<tenant>/<timestamp>/`: sorted, volatile-free JSON files plus one `.js` file per script, so an unchanged tenant gives an identical extract and Git diffs only show real changes. The folder is git-ignored for now; to keep the history on GitHub use a private repository, because it contains script sources and user data. You can give an extract a title when you run it; it is appended to the folder name after the date, separated by a space and shown in the extract dropdowns. The comparison skill writes an HTML report to `tenant-extracts/<tenant>/_reports/`. The software version comes from `/version.txt`. Computed field formula text is not available via the API, so computed fields are listed without formula. See `.claude/skills/tenant-configuration-extract/reference.md`. The extract also contains the picklists and the system and setup logs (logs only since the previous extract). The explorer is served at `http://localhost:8090/explorer/` and the Excel export is stored in `tenant-extracts/<tenant>/_exports/`. Restart `npm start` and run `npm install` after pulling this utility (adds `exceljs`).

### Launching the tenant explorer
The explorer is a web page served by the local server and reads the stored extracts offline (no tenant login needed once extracts exist).
1. Start the server if it is not running: `npm start` in the plm-assistant folder (check with `curl localhost:8090/api/status`).
2. Open it in one of these ways:
   - Browser: `http://localhost:8090/explorer/`. It opens on the latest extract. Choose another extract at the top and, to highlight changes, an older one under "Compare with".
   - Terminal: `open "http://localhost:8090/explorer/"`
   - Claude Code: run the skill **tenant-configuration-explorer** (for example "open the explorer and compare with the previous extract"). The **tenant-configuration-extract** skill can also open it right after an extract.
3. Direct links: `?extract=<timestamp>` selects an extract, `&compare=<older timestamp>` turns on change highlighting, `#view=<overview|workspaces|graph|workflow|scripts|access|picklists|timeline|changes>` selects a view. Example: `http://localhost:8090/explorer/?extract=<newer>&compare=<older>#view=changes`.

Views: overview, workspaces (fields by section, computed fields, tabs, scripts, relationships, group access), relationship graph, generated workflow diagrams, scripts (source, dependencies, usage), access (groups, roles, users, permission matrix), picklists, timeline of the system and setup logs, and changes between two extracts. "Download Excel" exports the selected extract. The styling follows the Weave design foundations (light gray and dark blue themes, Weave surface levels and color ramps); the Theme selector switches between automatic (follows the system), light gray and dark blue, or add `?theme=light` or `?theme=dark` to the link.

## Troubleshooting
If updates to Products fail with a 403 (for example in update-empty-user-selections or the requirements demo, which updates the product), add the permission "Admin Override Workflow Locks" for the Products workspace to your role and run again.

## Project layout
| Folder | Content |
|---|---|
| `.claude/skills/` | One folder per skill (`SKILL.md`, plus `reference.md` and `story-template.json` for the demo stories) |
| `lib/` | Config, auth, PLM client and the logic of each utility |
| `routes/` | HTTP API, one file per utility |
| `config/` | `tenant.json` and `ppm-mapping.json` (git-ignored); `tenant.example.json` shows the format |
| `.data/` | Tokens (git-ignored) |
| `work/` | Generated plans, stories, run results and downloaded or generated images (git-ignored) |
| `tenant-extracts/` | Timestamped tenant configuration extracts and comparison reports (git-ignored for now) |
| `test/` | Tests with a mocked API |

To add a utility: create `lib/<name>.js` and `routes/<name>.js`, mount the route in `server.js` and add a skill folder.

