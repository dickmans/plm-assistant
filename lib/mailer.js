// Sending for the daily digest. Settings in config/mail.json (git-ignored, see config/mail.example.json).
//   transport "powerautomate": POST each mail to a Power Automate flow ("When an HTTP request is received" -> "Send an email (V2)")
//   transport "smtp" (default): SMTP with nodemailer
//   mode "test": only the addresses in testRecipients get a mail (everyone else is skipped). mode "all": every user.
// Secrets (webhook URL, secret, SMTP password) can also come from the environment: MAIL_WEBHOOK_URL, MAIL_WEBHOOK_SECRET, MAIL_PASSWORD.
const fs   = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'config', 'mail.json');
const fail = (msg) => Object.assign(new Error(msg), { status: 400 });

function loadMailConfig(file = FILE) {
    if (!fs.existsSync(file)) throw fail('Mail is not configured: copy config/mail.example.json to config/mail.json and fill it in');
    const c = JSON.parse(fs.readFileSync(file, 'utf8'));
    const transport = c.transport === 'powerautomate' ? 'powerautomate' : 'smtp';
    const mode = c.mode === 'all' ? 'all' : 'test';
    const testRecipients = (c.testRecipients || []).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
    if (mode === 'test' && !testRecipients.length) throw fail('config/mail.json: mode "test" needs testRecipients');
    const base = { transport, mode, testRecipients, delayMs: Number(c.delayMs ?? (transport === 'powerautomate' ? 1000 : 0)) };
    if (transport === 'powerautomate') {
        const webhookUrl = process.env.MAIL_WEBHOOK_URL || c.webhookUrl || '';
        if (!/^https:\/\//.test(webhookUrl)) throw fail('config/mail.json: transport "powerautomate" needs webhookUrl (the HTTP POST URL of the flow trigger)');
        return { ...base, webhookUrl, secret: process.env.MAIL_WEBHOOK_SECRET || c.secret || '', from: 'PLM assistant (Power Automate)' };
    }
    const missing = ['host', 'port', 'from'].filter((k) => !c[k]);
    if (missing.length) throw fail(`config/mail.json is missing: ${missing.join(', ')}`);
    return { ...base, host: c.host, port: Number(c.port), secure: c.secure ?? Number(c.port) === 465, user: c.user || '', pass: process.env.MAIL_PASSWORD || c.pass || '', from: c.from };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Power Automate: one POST per mail. Attachments use the field names of the Outlook action (Name, ContentBytes), so the flow can pass the array on as it is.
// ContentBytes carries the plain file text, NOT base64: the Outlook action encodes it itself (sending base64 produced a double-encoded, unreadable .ics).
// Retries on 429 and 5xx (a flow run that fails returns 5xx or times out).
function powerAutomateSender(mc, fetchFn = fetch) {
    return {
        async send(mail) {
            const body = JSON.stringify({ secret: mc.secret || undefined, to: mail.to, toName: mail.name, subject: mail.subject, html: mail.html, attachments: mail.attachments.map((a) => ({ Name: a.name, ContentBytes: String(a.content) })) });
            let last;
            for (let i = 0; i < 3; i++) {
                if (i) await sleep(2000 * i);
                const res = await fetchFn(mc.webhookUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(120000) });
                if (res.ok) return;
                last = new Error(`Power Automate flow answered ${res.status} ${(await res.text().catch(() => '')).slice(0, 200)}`);
                if (res.status !== 429 && res.status < 500) break;
            }
            throw last;
        }
    };
}

function smtpSender(mc) {
    const nodemailer = require('nodemailer');
    const transport = nodemailer.createTransport({ host: mc.host, port: mc.port, secure: mc.secure, ...(mc.user ? { auth: { user: mc.user, pass: mc.pass } } : {}) });
    // `raw` sends the prepared MIME message (HTML, calendar files) unchanged
    return { send: (mail) => transport.sendMail({ envelope: { from: mc.from.replace(/^.*<|>.*$/g, ''), to: mail.to }, raw: mail.eml.replace(/^From: .*$/m, `From: ${mc.from}`) }) };
}

const createSender = (mc) => (mc.transport === 'powerautomate' ? powerAutomateSender(mc) : smtpSender(mc));

module.exports = { loadMailConfig, createSender, powerAutomateSender, sleep, FILE };
