---
name: daily-digest
description: Builds a daily work digest mail for every Fusion Manage user (or a chosen subset) from their My Outstanding Work list. Splits it into new tasks of the past 24 hours and still pending tasks, adds a follow-up table for tasks that left the list in the past week (current responsible user, action taken), and attaches .ics calendar files for new tasks with a due date. Dry run only for now (mails are written to files, nothing is sent). Use when an admin wants to preview or run the daily notification on demand.
---

# Daily digest

One mail per user, written from the user's own My Outstanding Work (read through impersonation, nothing is written to the tenant).

## What a mail contains
- **New tasks**: the state was set in the past 24 hours (`State Set On`). Each has a link that opens the task. Tasks with a due date also get an `.ics` file (all-day event on the due date, stable UID so a re-sent file updates the event).
- **Due this week**: still pending tasks (not the new ones) due from today until Sunday of the current calendar week. They also stay in Still pending.
- **Still pending**: everything else.
- **Order in every section**: tasks with a due date first, earliest due date first (overdue tasks therefore come first), then tasks without a due date, latest "in state since" first.
- **Subject and title**: the subject is always "Your Daily PLM Task Report"; the black header reads "Your Daily PLM Task Report of Dec 2nd, 2026" (date of the run).
- **Header counters**: new in 24 hours, still pending, overdue (new and pending tasks past their due date), urgent processes (new and pending tasks of the highlighted process types) and follow-ups.
- **Follow-ups**: tasks that were on the list at the previous run and are gone now. The table shows the current state, the responsible user now (item owners) and the last workflow action since the task reached the user, with who did it and when ("No action yet" otherwise). A task stays in the table for 7 days, and drops out early when it returns to the list.
- **Priority process types** (Change Requests, Change Orders, Lean Change Orders, Change Tasks, Problem Reports) are highlighted in all tables: pale yellow row, black marker bar and a "Priority" label, plus a legend above the first section.
- Escalated and delegated tasks are marked. The due date is the milestone date of the task.

Work from the plm-assistant folder. The local server (`npm start`) does all tenant access. Restart it after pulling this utility.

## 1. Preconditions
`curl -s localhost:8090/api/status` must show `configured`, `loggedIn` and `impersonationConfigured`. The Server-to-Server app is required because every user's list is read as that user. If anything is missing, run the **setup** skill first.

## 2. Ask the admin which users and workspaces
Default is all active users and all workspaces. Ask whether to restrict the run. Both kinds of list are case-insensitive, and when both include and exclude are given, include is applied first, then exclude.

**Users** (mail addresses):
- `include`: only these users get a digest.
- `exclude`: these users are skipped.

**Workspaces** (names or numeric ids, for example `"Change Requests; 83"`):
- `includeWorkspaces`: only tasks from these workspaces appear in the mails.
- `excludeWorkspaces`: tasks from these workspaces are left out.
- As a string, separate entries with commas or semicolons (names can contain spaces). As an array, one entry per item.
- The filter only decides what the mail shows. Snapshots and the follow-up list always keep every workspace, so changing the filter later never creates false follow-ups or loses tracked tasks. Follow-up lookups run only for the shown workspaces.
- A user whose tasks are all filtered out gets no mail (`nothing to send`). `filteredOutByWorkspace` in the report shows how many entries were hidden per user.

Entries that match no user or no outstanding work are reported as warnings, which usually means a typo.

## 3. Run (dry run)
`curl -s -X POST localhost:8090/api/digest/run -H 'Content-Type: application/json' -d '{"include":["a@x.com"],"exclude":["b@x.com"],"includeWorkspaces":["Change Requests","Problem Reports"],"excludeWorkspaces":["Audits"]}'`

Mails are written to `work/digest/<date>/<user>/`: `mail.html` (open in a browser), `mail.eml` (complete message with the .ics attachments), the `.ics` files, and `mail.json` (the data). `work/digest/<date>/report.json` has the run summary.

Add `"persist": false` for a pure preview. Without it, the run saves today's snapshot of each user's list and the follow-up list in `.data/digest/<tenant>/<mail>/` (one folder per tenant, so switching tenants with the setup skill never mixes snapshots or follow-ups); those files are what the next run compares against. Running twice on the same day is safe: the comparison is always against the latest snapshot of an earlier day.

## 3a. Sending and the daily schedule
- **Send**: `"dryRun": false` sends the mails. `config/mail.json` (git-ignored, template `config/mail.example.json`) selects the transport: `"powerautomate"` posts every mail to a Power Automate flow that sends it with the Outlook connector (flow build steps in [power-automate.md](power-automate.md)), `"smtp"` uses an SMTP server (nodemailer). `mode: "test"` only mails the addresses in `testRecipients`, everybody else is skipped; switch to `mode: "all"` only after the admin has reviewed the real mail. A failed send is reported per user (`status: "send failed"`) and does not stop the other users.
- **Daily job** (macOS launchd, Monday to Friday 07:00 local time, runs `scripts/run-digest.js` without the server, so the APS login in `.data/` must be valid): `node scripts/digest-schedule.js install | uninstall | status`. Log: `work/digest/launchd.log`. Manual run: `node scripts/run-digest.js [--dry]`.

## 4. Report to the admin
Per user: new, pending and follow-up counts, number of calendar files, and the path of the mail. Call out:
- `skipped` users (no mail address, user record not readable, filtered out by include or exclude).
- `warnings` on a user: the work list could not be refreshed in time, so the mail may be out of date and the snapshot was **not** saved (this prevents false follow-ups tomorrow).
- Users with `status` `error`.
- The first run has no earlier snapshot, so the follow-up table is empty until the second day.

Offer to open `mail.html` of one user so the admin can review the layout.

## Mail design
The mail follows the Autodesk brand (brand.autodesk.com), applied for email:
- **Arial**, because email clients cannot embed Artifakt. Headings and labels in sentence case.
- **Autodesk Black** header (no logo, to save space; title "Your Daily PLM Task Report", subtitle with user name and report date, and an "Find your latest outstanding work list in PLM" link to the tenant landing page), White body, **Warm Slate** hairlines and table headers, **Slate** for secondary text.
- **Hello Yellow** only for the three numbers in the black header, never next to White (contrast 1.07:1).
- **Dusk** is the one functional tertiary color, used only for the "Overdue" tag, with Black text because White on Dusk fails contrast.
- Rounded corners only on small objects (tags). Tables and containers stay square. Spacing in multiples of 4 px.
- Do not add colors, fonts or a second call to action without checking the Autodesk brand guidance (the `autodesk-brand-visual` skill).

## Notes
- Every read of a work list makes Fusion Manage start a recalculation, so `recalculating` is almost always true. The utility reads, waits a few seconds and reads again until the list is newer than its own refresh. Expect a few seconds per user.
- A new task whose due date is already past still gets an `.ics` file; its event lands in the past.
- "Responsible now" comes from the item owners, which can differ from who the workflow expects to act.
