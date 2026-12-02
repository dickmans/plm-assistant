---
name: tenant-configuration-explorer
description: Opens the interactive tenant explorer for the stored Fusion Manage tenant configuration extracts (workspaces and fields, relationship graph, workflow diagrams, scripts with source and dependencies, groups, roles and permission matrix, picklists, activity timeline from the system and setup logs, and changes between two extracts), or exports an extract to an Excel workbook. Use when the user wants to explore, browse, visualize or document the tenant configuration, or wants the tenant documentation as Excel file.
---

# Tenant configuration explorer

Interactive, offline view of the extracts made by **tenant-configuration-extract**, plus an Excel export of any extract. Both only read local files in `tenant-extracts/<tenant>/` and do not call the tenant.

Work from the plm-assistant folder. The local server (`npm start`) serves the explorer. Restart it after pulling this utility.

## 1. Preconditions
`curl -s localhost:8090/api/status` must answer (if not, ask the user to run `npm start`). `curl -s localhost:8090/api/explorer/extracts` lists the extracts. With none, offer to run **tenant-configuration-extract** first.

## 2. Find out what the user wants
- **Explore** (default): open the explorer.
- **Compare**: open the explorer with a baseline so changes are highlighted everywhere.
- **Excel**: export one extract to a workbook.

If the request does not say which extract, use the latest. Ask only when the request is ambiguous (for example "compare" with more than two extracts and no period given).

## 3. Explore
If the user only asks how to launch it, give the steps (start `npm start`, open `http://localhost:8090/explorer/`, or run this skill) and offer to open it. Otherwise open `http://localhost:8090/explorer/` with `open` (macOS). Deep links:
- `?extract=<timestamp>` selects an extract (default: latest). `&theme=light|dark` forces the Weave light gray or dark blue theme (default: follows the system).
- `&compare=<older timestamp>` adds change highlighting (badges in lists, a Changes tab, script source diffs, highlighted workflow states and transitions). The Changes tab breaks the changes down by area and by workspace, shows one tab per area, can group them by item or by type of change (labels, sequence, validation, visibility, ...), and opens a slide-in per entry: details for added and removed elements, side-by-side forms, workflows and source for changed ones.
- `#view=<overview|workspaces|graph|workflow|scripts|access|picklists|timeline|changes>` selects a view, with optional `&ws=<id>`, `&script=<id>`, `&sub=<tab>`.

Tell the user what is in it:
- **Overview**: counts, main menu, general settings, version, and the change summary in compare mode.
- **Workspaces**: fields by section with computed fields marked, tabs, workflow, scripts used, related workspaces, group access.
- **Relationships**: circular graph of workspace relationships (relationships, BOM, managed items, project), filterable, click to highlight.
- **Workflows**: generated diagram of states and transitions, click for permissions, approvers and scripts.
- **Scripts**: source, library dependencies, where used, unused scripts, source diff in compare mode.
- **Access**: groups, roles, users, and a role/permission matrix.
- **Picklists**: values and the fields using them.
- **Timeline**: system and setup log events accumulated over all extracts up to the selected one, as a histogram per day or hour with extract markers, filters by user, action and text, and top lists. Click a bar to see that day.
- **Changes** (compare mode): all differences with before and after values.

## 4. Excel export
`curl -s -X POST localhost:8090/api/tenant-export/excel -H 'Content-Type: application/json' -d '{"extract":"<timestamp>"}'` returns `{ "file": ... }`, stored in `tenant-extracts/<tenant>/_exports/` (add `"into":"extract"` to store it in the extract's own folder instead, which tenant-configuration-extract does when asked). Open it with `open -R "<file>"`. The explorer has the same export as button "Download Excel".

Sheets: Overview, Menu categories, Workspaces (one row per field), Computed fields, Tabs, Relationships, Workflow states, Workflow transitions, Scripts, Script usage, Script dependencies, Picklists, Picklist values, Users, Groups, Roles, user/group, group/role and group workspace assignments, Security matrix (roles by permissions), System log, Setup log (the logs include all entries stored up to that extract). All sheets have filters and a frozen header row.

## Notes
- The workflow diagram layout is generated, because diagram coordinates are not part of the configuration.
- Computed field formula text is not available via the REST API, so computed fields are only marked.
- Log history starts at the first extract that included logs: the first such extract holds the complete log available in the tenant, later extracts only add new entries. Gaps are possible if the tenant trims its logs between extracts.
