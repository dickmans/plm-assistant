const express = require('express');
const compare = require('../lib/tenantcompare');
const router  = express.Router();

// body: { from?, to? }  extract timestamps (or "previous" / "latest"). Default: the two most recent extracts.
// Local files only; writes tenant-extracts/<tenant>/_reports/<from>__<to>.html and .json
router.post('/api/tenant-compare/run', (req, res, next) => {
    try { res.json(compare.run(req.body || {})); } catch (e) { next(e); }
});

module.exports = router;
