---
name: tenant-configuration-comparison
description: Compares two stored extracts of the Fusion Manage tenant configuration (made by tenant-configuration-extract) and summarizes all changes visually, per area (workspaces, fields, picklists, computed fields, workflow, scripts, users, groups, roles, assignments, menu, relationships, version), with an HTML report including script source diffs. Use when the user wants to see what changed in the tenant configuration over time, or when called by tenant-configuration-extract after a new extract.
---

# Tenant configuration comparison

Compares two extracts stored in `tenant-extracts/<tenant>/` and shows what was added, removed and changed. The comparison only reads local files, it does not call the tenant.

Work from the plm-assistant folder. The local server (`npm start`) runs the comparison. Restart it after pulling this utility.

## 1. Preconditions
`curl -s localhost:8090/api/status` must answer (if not, ask the user to run `npm start`). Then `curl -s localhost:8090/api/tenant-extract/list`. At least two extracts are needed. With fewer, tell the user and offer to run **tenant-configuration-extract**.

## 2. Choose the extracts
- Called with `from=` and `to=` timestamps (for example by tenant-configuration-extract): use them.
- Called standalone: use the two most recent extracts. If the user names dates or asks for another period (for example "compared to last month"), pick the matching timestamps from the list. Say which two extracts are compared (timestamp and tenant version of each). Ask only if the request is ambiguous.

## 3. Run
```
curl -s -X POST localhost:8090/api/tenant-compare/run -H 'Content-Type: application/json' -d '{"from":"<timestamp>","to":"<timestamp>"}'
```
`{}` compares the two most recent extracts, `"from":"previous"` and `"to":"latest"` are accepted. The response has `totals`, per area `added`, `changed`, `removed`, `total` and a few `examples`, `unchangedAreas`, `limitations`, and the paths `htmlReport` and `jsonReport`.

## 4. Present the changes visually
1. Open the HTML report for the user: `open "<htmlReport>"`. It has summary tiles, a chart of changes per area and expandable details with before/after values and script source diffs.
2. In the chat, show a compact visual summary:
   - One line with the two compared extracts and the totals (added, changed, removed).
   - A bar chart per area with changes, in text, for example `Scripts and sources  ████████ +2 ~5 −1`, plus the list of unchanged areas in one line.
   - Group the headlines by meaning: **access and security** (users, groups, roles, assignments), **process** (workflow states and transitions, scripts, script usage and dependencies), **data model** (workspaces, tabs, sections, fields, computed fields, relationships) and **tenant** (version, general settings, main menu).
   - Name the most important concrete changes (use `examples`; read details from `jsonReport` for the areas that matter: it holds every change with before and after values, and `source` line diffs for scripts).
3. If the tenant software version changed, say so first: some differences may be caused by the update and not by an administrator.
4. If nothing changed, say that clearly (two extracts of an unchanged tenant are identical) and still give the report path.

Unless the explorer was already opened by the caller, also offer the interactive view with the same changes highlighted: `http://localhost:8090/explorer/?extract=<to>&compare=<from>#view=changes` (skill **tenant-configuration-explorer**). Offer to drill into one area, for example the source diff of a changed script or who got a role.

## Notes
- Matching is by id inside the tenant, so a renamed workspace, script or field is reported as changed (with the previous name) and not as removed and added. Main menu categories are matched by name, so a renamed category appears as removed and added.
- Computed field formula text is not part of the extracts (not exposed by the REST API). Fields that became or stopped being computed are reported.
- Reports are written to `tenant-extracts/<tenant>/_reports/` and can be opened again at any time.
- Warnings recorded in an extract (`from.warnings`, `to.warnings`) mean parts of it may be incomplete. Mention them if they differ between the two extracts, because that can look like changes.
