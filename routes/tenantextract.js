const express = require('express');
const config  = require('../lib/config');
const extract = require('../lib/tenantextract');
const router  = express.Router();

// Read-only against the tenant: reads the full configuration and stores it under tenant-extracts/<tenant>/<timestamp>/ (local files only).
// Optional JSON body { "title": "Before release" } is appended to the folder name after the timestamp.
// Takes one to several minutes depending on the number of workspaces and scripts.
router.post('/api/tenant-extract/run', async (req, res, next) => {
    try { res.json(await extract.run({ title: req.body?.title })); } catch (e) { next(e); }
});

// All stored extracts of the configured tenant, oldest first
router.get('/api/tenant-extract/list', (req, res, next) => {
    try {
        const tenant = config.load().tenant;
        res.json({ tenant, root: extract.tenantRoot(tenant), extracts: extract.listExtracts(tenant) });
    } catch (e) { next(e); }
});

module.exports = router;
