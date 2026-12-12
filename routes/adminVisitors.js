// Super-admin landing-site visitor analytics (admin "Visitor insights" page).
//
//   GET /api/admin/visitors/overview?range=today|yesterday|24h|7d|30d|90d|12m (or from/to=YYYY-MM-DD)
//   GET /api/admin/visitors/live
//   GET /api/admin/visitors/sessions?…filters&page=&limit=
//   GET /api/admin/visitors/sessions/:sessionId
const router = require('express').Router();
const ctrl = require('../controllers/visitorAnalyticsController');
const { authenticate, authorize } = require('../middleware/auth');

router.use(authenticate, authorize('super_admin'));

router.get('/overview', ctrl.getOverview);
router.get('/live', ctrl.getLive);
router.get('/sessions', ctrl.listSessions);
router.get('/sessions/:sessionId', ctrl.getSession);

module.exports = router;
