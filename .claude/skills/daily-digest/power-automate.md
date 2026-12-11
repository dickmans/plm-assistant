# Power Automate flow for the daily digest

plm-assistant builds every mail and posts it to a flow; the flow sends it with the Outlook connector. Scheduling stays with the launchd job (see SKILL.md). The "When an HTTP request is received" trigger is a **premium** connector.

## Build the flow (once)
1. **Create an instant cloud flow** with the trigger **When an HTTP request is received**. Who can trigger the flow: *Anyone*. Paste this request body JSON schema:
```json
{
  "type": "object",
  "properties": {
    "secret": { "type": "string" },
    "to": { "type": "string" },
    "toName": { "type": "string" },
    "subject": { "type": "string" },
    "html": { "type": "string" },
    "attachments": { "type": "array", "items": { "type": "object", "properties": { "Name": { "type": "string" }, "ContentBytes": { "type": "string" } }, "required": ["Name", "ContentBytes"] } }
  },
  "required": ["to", "subject", "html"]
}
```
2. **Condition**: `secret` (dynamic content) *is equal to* a long random string you make up. Put the same string in `config/mail.json` as `secret`. In the *No* branch add **Response** (status 401) and **Terminate** (Failed). This keeps anybody who finds the URL from sending mail through the flow.
3. In the *Yes* branch add **Office 365 Outlook: Send an email (V2)**, or **Send an email from a shared mailbox (V2)** (recommended: the mails then do not depend on one person; the flow owner needs Send As rights on the mailbox):
   - To: `to`; Subject: `subject`; Body: `html` (the body is HTML).
   - Advanced options, **Attachments**: click the *Switch to input entire array* icon and enter the expression `triggerBody()?['attachments']`. The payload already uses the field names the action expects (`Name`, `ContentBytes`).
4. Add **Response** (status 200) after the send action. Add a second **Response** (status 500) and set its *Configure run after* to *has failed* for the send action, so a failed send is reported back to plm-assistant (it retries 429 and 5xx answers twice).
5. Save, open the trigger and copy the **HTTP POST URL**. It contains a signature, treat it like a password.

## Configure plm-assistant
`config/mail.json` (git-ignored; the example is `config/mail.example.json`):
```json
{ "transport": "powerautomate", "webhookUrl": "<HTTP POST URL>", "secret": "<same string as in the flow>", "mode": "test", "testRecipients": ["you@example.com"] }
```
- `mode: "test"` mails only `testRecipients`. Switch to `"all"` after you reviewed the real mail in your inbox.
- The webhook URL and secret can be set as environment variables `MAIL_WEBHOOK_URL` and `MAIL_WEBHOOK_SECRET` instead. `delayMs` (default 1000) pauses between mails.

## Test
`node scripts/run-digest.js` sends to the test recipients only. Check the flow run history (Power Automate, *Run history*) if a mail does not arrive; plm-assistant also reports `send failed` per user in the console and in `work/digest/launchd.log`.

## Payload sent per mail
`{ secret, to, toName, subject, html, attachments: [{ Name, ContentBytes (plain file text, not base64: the Outlook action encodes it) }] }`, one POST per user. The calendar files (.ics) of new tasks with a due date are the attachments.

## Limits to keep in mind
- Outlook connector limits (message size, sends per day per connection) apply. Flow runs of a licensed user can be throttled, hence the pause between mails.
- A flow connection breaks when its owner leaves or the password changes; use a service account or shared mailbox.
