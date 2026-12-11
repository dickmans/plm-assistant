#!/usr/bin/env node
// Runs the daily digest without the Express server (used by the launchd job). Usage: node scripts/run-digest.js [--dry]
// Sends by SMTP (config/mail.json) unless --dry is given. Exit code 1 when the run or any mail failed.
const digest = require('../lib/digest');

(async () => {
    const dry = process.argv.includes('--dry');
    const started = new Date().toISOString();
    try {
        const r = await digest.run({ dryRun: dry });
        const sent = r.users.filter((u) => u.sent).length, failed = r.users.filter((u) => u.status === 'error' || u.status === 'send failed');
        console.log(`${started} digest ${dry ? 'dry run' : 'sent'}: ${r.users.length} mails prepared, ${sent} sent, ${failed.length} failed, mode ${r.mode || 'dry'}`);
        for (const u of failed) console.error(`  ${u.mail}: ${u.status}: ${u.error}`);
        for (const w of r.warnings) console.error(`  warning: ${w}`);
        process.exit(r.ok ? 0 : 1);
    } catch (e) { console.error(`${started} digest failed: ${e.message}`); process.exit(1); }
})();
