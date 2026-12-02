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
`curl -s localhost:8090/api/tenant-extract/list` returns the stored extracts (oldest first). Ask everything in one AskUserQuestion call (up to three questions), before extracting, then remember the answers.

- **Excel export** (always ask): "Also generate the Excel workbook of the new extract and store it in the extract folder?" Options: "Extract and generate Excel (Recommended)" and "No Excel".
- **Comparison** (only if at least one extract exists): "Compare the new extract with the previous one (name its timestamp and tenant version) once the extraction is complete?" Options: "Extract and compare with previous (Recommended)" and "Extract only".
- **Explorer** (always ask): "Open the interactive explorer (visual comparison) in the browser as soon as the extraction has finished?" Options: "Open explorer afterwards (Recommended)" and "Do not open". With an earlier extract the explorer opens with the comparison against the previous extract highlighted, without one it opens on the new extract.
- **No extract yet**: do not ask about the comparison, tell the user this run becomes the baseline and that comparisons start with the next run.

## 3. Run the extract
`curl -s -m 900 -X POST localhost:8090/api/tenant-extract/run`

Takes roughly 30 seconds to a few minutes (about 25 API calls per workspace plus one per script). Tell the user it is running. The call is read-only, so no further approval is needed. Only one extract can run at a time (409 otherwise).

**Order after the call returns**: first the Excel export (4a, if chosen), then open the explorer if chosen (step 6, "Open explorer afterwards"), then the report (4) and the comparison summary (5). Opening the browser must not wait for the report.

## 4. Report
Show: tenant, tenant software version (`tenantVersion.release`, build date), the timestamp and folder, and a compact table of `counts` (picklists, new system and setup log entries since the previous extract, workspaces, tabs, fields, computed fields, workflow states and transitions, scripts and library scripts, script usages and dependencies, users, groups, roles, the three assignment types, menu categories, workspace relationships, general settings).

Then, always:
- **Warnings** (`warnings`): list them. Typical causes are a 500 for system users such as `tenant_admin` (harmless) or a 403 because the user lacks admin permission for that area. Say which part of the extract is incomplete. Never hide warnings.
- **Limitations** (`limitations`): the REST API does not return the formula text of computed fields, so computed fields are listed (workspace, section, type, editability) with `formula: null`. The comparison still reports fields that became or stopped being computed. Offer to add formula text manually if the user wants it.
- **Storage**: `tenant-extracts/` is git-ignored for now. To keep the history on GitHub, put the folder into a private repository: the extract contains script sources and user names and email addresses, so never publish it. Commit each extract as it is, one commit per timestamp.

## 4a. Excel (only if confirmed in step 2)
`curl -s -X POST localhost:8090/api/tenant-export/excel -H 'Content-Type: application/json' -d '{"extract":"<timestamp>","into":"extract"}'` writes `<tenant> <timestamp>.xlsx` into the folder of the new extract (`tenant-extracts/<tenant>/<timestamp>/`) and returns its path. Takes a few seconds. Report the path (`open -R "<file>"` reveals it). The workbook is a binary file: if the extract folder is committed to Git, tell the user they may want to leave `*.xlsx` out of the history (`.gitignore`). If the user declined Excel, mention that it can be created later with **tenant-configuration-explorer**.

## 5. Compare (only if confirmed in step 2)
Invoke the **tenant-configuration-comparison** skill (Skill tool) with the two timestamps (open the explorer from step 6 before this, if chosen, and tell the comparison skill not to open it a second time), for example args `from=<previous timestamp> to=<new timestamp>`. Do not run the comparison if the user chose "Extract only", but mention that they can run it any time.

## 6. Explorer (as chosen in step 2)
- **Open explorer afterwards**: right after the extraction (and the Excel export, if chosen) has finished, open the browser, before writing the long report:
  `open "http://localhost:8090/explorer/?extract=<new timestamp>&compare=<previous timestamp>"` (leave out `&compare=...` if there is no previous extract). Add `#view=changes` when a comparison exists, so the Changes tab is shown. Say that it was opened and what to look at (Changes tab, Timeline with the new log events).
- **Do not open**: end the report with the instructions to open it later and offer to launch it now:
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
