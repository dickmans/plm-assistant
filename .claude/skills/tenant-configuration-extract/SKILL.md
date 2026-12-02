---
name: tenant-configuration-extract
description: Extracts the complete configuration of the Fusion Manage tenant (workspaces, tabs, fields, computed fields, scripts and sources, script usage and library dependencies, workflow states and transitions, users, groups, roles and their assignments, picklists, main menu categories, workspace relationships, general settings, software version, and the system and setup logs) and stores it offline with a timestamp as small JSON files that can be put on GitHub. Keeps the full history of extracts and, on request, compares the new extract with the previous one using tenant-configuration-comparison. Use when the user wants to document, back up or snapshot the tenant configuration, or track configuration changes over time.
---

# Tenant configuration extract

Reads the whole configuration of the connected tenant (read-only, nothing in the tenant is changed) and writes it to `tenant-extracts/<tenant>/<UTC timestamp>/` in the plm-assistant folder. Every run creates a new folder, so the folders form the history. Files are sorted and free of volatile data (last login, workflow diagram coordinates), so two extracts of an unchanged tenant are identical and Git diffs only show real changes.

Work from the plm-assistant folder. The local server (`npm start`) does all tenant access. Restart it after pulling this utility. Layout, source APIs and limitations are in [reference.md](reference.md).

## 1. Preconditions
`curl -s localhost:8090/api/status` must show `configured` and `loggedIn`. If the server does not answer, ask the user to run `npm start` in the plm-assistant folder. If not configured or not logged in, run the **setup** skill first. The logged-in user needs administrator permissions, otherwise users, groups, roles and setup data come back with warnings.

## 2. Ask the options first
`curl -s localhost:8090/api/tenant-extract/list` returns the stored extracts (oldest first). Ask everything in one AskUserQuestion call (three questions: title, Excel, after the extraction; the last one is single select), before extracting, then remember the answers.

- **Title** (always ask): "Give this extract a title? It is appended to the folder name after the date and shown in the extract dropdowns of the explorer (for example 'Before release 2026.2')." Options: "No title" and "Enter a title" (the user types it under Other). Titles up to 80 characters; letters and digits stay, other characters become hyphens in the folder name (`<timestamp> <Title-slug>`, a space after the date).
- **Excel export** (always ask): "Also generate the Excel workbook of the new extract and store it in the extract folder?" Options: "Extract and generate Excel (Recommended)" and "No Excel".
- **After the extraction** (always ask, single select: the user can pick only one): "What should happen after the extraction has finished?" Options, in this order:
  1. "Do nothing": only extract (and the Excel export, if chosen above).
  2. "Open Excel file": opens the workbook of the new extract. If the user declined the Excel export above, this choice enables it anyway: generate the workbook (step 4a) and open it.
  3. "Open explorer (Default)": opens the explorer on the new extract, without a comparison. Mark it as the default.
  4. "Open explorer in comparison mode": opens the explorer with the new extract compared with the previous one (Changes tab), and also runs the comparison summary (step 5). Only offer it if at least one extract exists (name the previous extract's timestamp, title and tenant version in the option description).
- **No extract yet**: leave out "Open explorer in comparison mode", tell the user this run becomes the baseline and that comparisons start with the next run.

## 3. Run the extract
`curl -s -m 900 -X POST localhost:8090/api/tenant-extract/run -H 'Content-Type: application/json' -d '{"title":"<title>"}'` (omit the body if the user chose no title). Use the returned `timestamp` (the folder name, including the title suffix) as the extract id in all later calls. It can contain a space: URL-encode it as `%20` in `open` URLs and quote it in shell commands.

Takes roughly 30 seconds to a few minutes (about 25 API calls per workspace plus one per script). Tell the user it is running. The call is read-only, so no further approval is needed. Only one extract can run at a time (409 otherwise).

**Order after the call returns**: first the Excel export (4a, if chosen above or via "Open Excel file"), then open the Excel file or the explorer as chosen (step 6), then the report (4) and the comparison summary (5). Opening the browser must not wait for the report.

## 4. Report
Show: tenant, tenant software version (`tenantVersion.release`, build date), the title (if any), the timestamp and folder, and the `counts` as a table with only two columns (Area, Count), one row per entry, in this order:
1. Users, groups, roles
2. User/group assignments, group/role assignments, group workspace access
3. Menu categories
4. Workspaces, workspace relationships
5. Tabs, fields, picklists, computed fields, workflow states, workflow transitions
6. Scripts (with the number of library scripts), script usages, script dependencies
7. New system log entries and new setup log entries since the previous extract
8. General settings (last row)

Then, always:
- **Warnings** (`warnings`): list them. Typical causes are a 500 for system users such as `tenant_admin` (harmless) or a 403 because the user lacks admin permission for that area. Say which part of the extract is incomplete. Never hide warnings.
- **Limitations** (`limitations`): the REST API does not return the formula text of computed fields, so computed fields are listed (workspace, section, type, editability) with `formula: null`. The comparison still reports fields that became or stopped being computed. Offer to add formula text manually if the user wants it.

## 4a. Excel (if confirmed in step 2, or if the user chose "Open Excel file")
`curl -s -X POST localhost:8090/api/tenant-export/excel -H 'Content-Type: application/json' -d '{"extract":"<timestamp>","into":"extract"}'` writes `<tenant> <timestamp>.xlsx` into the folder of the new extract (`tenant-extracts/<tenant>/<timestamp>/`) and returns its path. Takes a few seconds. Report the path (`open -R "<file>"` reveals it). The workbook is a binary file: if the extract folder is committed to Git, tell the user they may want to leave `*.xlsx` out of the history (`.gitignore`). If the user declined Excel, mention that it can be created later with **tenant-configuration-explorer**.

## 5. Compare (only for "Open explorer in comparison mode")
Open the explorer first (step 6, comparison mode), then invoke the **tenant-configuration-comparison** skill (Skill tool) with the two timestamps and tell it not to open the explorer a second time, for example args `from=<previous timestamp> to=<new timestamp>`. With any other choice, do not run the comparison, but mention that it can be run any time.

## 6. Follow-up action (as chosen in step 2)
- **Open Excel file**: after the workbook exists (step 4a), `open "<file>"`. Say that it was opened.
- **Open explorer**: right after the extraction (and the Excel export, if chosen) has finished, before writing the long report:
  `open "http://localhost:8090/explorer/?extract=<new timestamp>"` (URL-encode a space in the timestamp as `%20`). Say that it was opened and what to look at (Timeline with the new log events).
- **Open explorer in comparison mode**: `open "http://localhost:8090/explorer/?extract=<new timestamp>&compare=<previous timestamp>#view=changes"`. Say that it was opened on the Changes tab.
- **Do nothing**: end the report with the instructions to open the explorer later and offer to launch it now:
  - The server must be running (`npm start` in the plm-assistant folder).
  - Open `http://localhost:8090/explorer/` in a browser, pick the extract at the top and, to see changes, an older extract under "Compare with".
  - Or run the **tenant-configuration-explorer** skill.
  Then ask with AskUserQuestion "Launch the explorer now?" (options "Launch now" and "Not now"). If the user accepts, open it as above. If the user declines, do nothing more. Whenever the user asks again later, launch it again without further questions.

## Logs
The system and setup logs are stored incrementally: the first extract stores all entries the tenant still has, every later extract only the entries newer than the newest entry of the previous extract (`manifest.logs`). The explorer timeline joins them across extracts. Logs are events, not configuration, so the comparison ignores them.

## Troubleshooting
- **401 or "Not logged in"**: run **setup** to log in again.
- **Warnings for many workspaces with status 403**: the user lacks administrator permissions, extract with an administrator account.
- **Partial folder `<timestamp>.partial`**: left over from an aborted run, safe to delete. It is ignored by the list and the comparison.
