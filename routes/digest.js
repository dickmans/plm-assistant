const express = require('express');
const digest  = require('../lib/digest');
const router  = express.Router();

// body: { include?, exclude?, includeWorkspaces?, excludeWorkspaces?, persist? }
// include/exclude: user mail addresses (array or comma separated string).
// includeWorkspaces/excludeWorkspaces: workspace names or ids (array, or a string separated by commas or semicolons).
// Default dry run: the mails are written to work/digest/<date>/<user>/ (.html, .eml, .ics). dryRun:false also sends them by SMTP
// (config/mail.json; mode "test" limits the recipients to testRecipients). persist:false = preview without updating the daily snapshots and follow-ups.
router.post('/api/digest/run', async (req, res, next) => {
    try { const { dryRun, include, exclude, includeWorkspaces, excludeWorkspaces, persist } = req.body || {};
        res.json(await digest.run({ dryRun: dryRun !== false, include, exclude, includeWorkspaces, excludeWorkspaces, persist })); }
    catch (e) { next(e); }
});

module.exports = router;
