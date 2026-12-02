const express = require('express');
const fs      = require('fs');
const path    = require('path');
const ds      = require('../lib/datasources');
const router  = express.Router();

const WORK = path.join(__dirname, '..', 'work');

// body: { workspace?, filter?, limit? }   read only; full result also saved to work/data-sources-scan.json
router.post('/api/data-sources/scan', async (req, res, next) => {
    try {
        const { workspace, filter, limit } = req.body || {};
        const report = await ds.scan({ workspace, filter, limit });
        fs.mkdirSync(WORK, { recursive: true });
        fs.writeFileSync(path.join(WORK, 'data-sources-scan.json'), JSON.stringify(report, null, 2));
        res.json(report);
    } catch (e) { next(e); }
});

// body: { plan:[{link,title?,sources:[...]}], dryRun?, limit? }   dryRun defaults to TRUE - writing requires dryRun:false
router.post('/api/data-sources/apply', async (req, res, next) => {
    try {
        const { plan, dryRun, limit } = req.body || {};
        if (!Array.isArray(plan)) return res.status(400).json({ error: 'plan must be an array' });
        res.json(await ds.apply(plan, { dryRun: dryRun !== false, limit }));
    } catch (e) { next(e); }
});

module.exports = router;
