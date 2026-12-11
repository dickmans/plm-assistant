#!/usr/bin/env node
// Installs or removes the macOS launchd job that sends the daily digest. Usage: node scripts/digest-schedule.js install|uninstall|status
// Runs Monday to Friday at 07:00 local time; a run missed while the Mac sleeps happens on wake-up. Log: work/digest/launchd.log
const fs = require('fs'), path = require('path'), os = require('os'), { execFileSync } = require('child_process');

const LABEL = 'com.plm-assistant.daily-digest', ROOT = path.join(__dirname, '..');
const PLIST = path.join(os.homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`), LOG = path.join(ROOT, 'work', 'digest', 'launchd.log');
const domain = `gui/${process.getuid()}`;
const launchctl = (...a) => execFileSync('launchctl', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const x = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

function plist() {
    const days = [1, 2, 3, 4, 5].map((d) => `        <dict><key>Weekday</key><integer>${d}</integer><key>Hour</key><integer>7</integer><key>Minute</key><integer>0</integer></dict>`).join('\n');
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
    <key>Label</key><string>${LABEL}</string>
    <key>ProgramArguments</key><array><string>${x(process.execPath)}</string><string>${x(path.join(ROOT, 'scripts', 'run-digest.js'))}</string></array>
    <key>WorkingDirectory</key><string>${x(ROOT)}</string>
    <key>StartCalendarInterval</key><array>
${days}
    </array>
    <key>StandardOutPath</key><string>${x(LOG)}</string>
    <key>StandardErrorPath</key><string>${x(LOG)}</string>
</dict></plist>
`;
}

const cmd = process.argv[2];
if (cmd === 'install') {
    fs.mkdirSync(path.dirname(LOG), { recursive: true }); fs.mkdirSync(path.dirname(PLIST), { recursive: true });
    try { launchctl('bootout', `${domain}/${LABEL}`); } catch { /* not loaded yet */ }
    fs.writeFileSync(PLIST, plist());
    launchctl('bootstrap', domain, PLIST);
    console.log(`Installed ${PLIST}\nRuns Monday to Friday at 07:00 local time. Log: ${LOG}`);
} else if (cmd === 'uninstall') {
    try { launchctl('bootout', `${domain}/${LABEL}`); } catch { /* not loaded */ }
    if (fs.existsSync(PLIST)) fs.unlinkSync(PLIST);
    console.log('Removed the daily digest job.');
} else if (cmd === 'status') {
    try { console.log(launchctl('print', `${domain}/${LABEL}`).split('\n').filter((l) => /state|program|last exit|runs/i.test(l)).join('\n')); } catch { console.log('Not installed.'); }
} else { console.log('Usage: node scripts/digest-schedule.js install|uninstall|status'); process.exit(1); }
