// Backend of the tenant explorer UI (public/explorer) and the Excel export. Local files only, no tenant calls.
const express  = require('express');
const path     = require('path');
const config   = require('../lib/config');
const extract  = require('../lib/tenantextract');
const explorer = require('../lib/tenantexplorer');
const compare  = require('../lib/tenantcompare');
const excel    = require('../lib/tenantexcel');
const router   = express.Router();

router.use('/explorer', express.static(path.join(__dirname, '..', 'public', 'explorer')));

router.get('/api/explorer/extracts', (req, res, next) => {
    try { const tenant = config.load().tenant; res.json({ tenant, extracts: extract.listExtracts(tenant) }); } catch (e) { next(e); }
});
router.get('/api/explorer/model', (req, res, next) => { try { res.json(explorer.loadModel(req.query.extract)); } catch (e) { next(e); } });
router.get('/api/explorer/logs',  (req, res, next) => { try { res.json(explorer.loadLogs(req.query.extract)); } catch (e) { next(e); } });
router.get('/api/explorer/script', (req, res, next) => { try { res.type('text/plain').send(explorer.scriptSource(req.query.extract, req.query.id)); } catch (e) { next(e); } });
router.get('/api/explorer/changes', (req, res, next) => {
    try { res.json(compare.compareExtracts(explorer.find(req.query.from).dir, explorer.find(req.query.to).dir)); } catch (e) { next(e); }
});
router.get('/api/explorer/excel', async (req, res, next) => {
    try { const file = await excel.exportExcel(req.query.extract); res.download(file); } catch (e) { next(e); }
});
// same export, returns the file path (used by the skill)
router.post('/api/tenant-export/excel', async (req, res, next) => {
    try { const b = req.body || {}; res.json({ file: await excel.exportExcel(b.extract, b.into === 'extract' ? 'extract' : 'exports') }); } catch (e) { next(e); }
});

module.exports = router;
