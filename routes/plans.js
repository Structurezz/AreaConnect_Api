const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/planController');
const { requireEstate } = require('../middleware/auth');
const { authenticate, authorize, scopeToEstate } = require('../middleware/auth');

// Paystack webhook — needs the raw body for HMAC verification, so this route
// uses express.raw() instead of the global JSON parser. Must be declared
// before any router.use(express.json()) higher up — it is (plans router is
// mounted after global JSON parsing, so we parse here manually).
router.post(
  '/webhook',
  express.raw({ type: 'application/json', limit: '2mb' }),
  (req, res, next) => {
    try {
      // Normally the global JSON parser already parsed the body and kept the
      // raw bytes in req.rawBody (see index.js). Only parse here if it didn't.
      if (req.rawBody === undefined) {
        req.rawBody = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
        req.body = req.rawBody ? JSON.parse(req.rawBody) : {};
      }
      next();
    } catch (e) {
      return res.status(400).json({ success: false, message: 'Invalid JSON' });
    }
  },
  ctrl.paystackWebhook
);

// Public — pricing page (no auth)
router.get('/public', ctrl.getPlans);
router.get('/offers', ctrl.getPublicOffers); // ?siteType=&size= priced per sector

router.get('/my-offers', authenticate, scopeToEstate, ctrl.getMyOffers);

// Estate manager — view own subscription + self-serve upgrade
router.get('/my-subscription', authenticate, scopeToEstate, ctrl.getMySubscription);
router.post('/upgrade/initialize', authenticate, authorize('estate_manager', 'super_admin'), scopeToEstate, requireEstate, ctrl.initializeUpgrade);
router.get('/upgrade/verify/:reference', authenticate, authorize('estate_manager', 'super_admin'), scopeToEstate, requireEstate, ctrl.verifyUpgrade);

// Admin only
const adminOnly = [authenticate, authorize('super_admin')];

router.get('/sector-pricing', ...adminOnly, ctrl.getSectorPricing);
router.put('/sector-pricing', ...adminOnly, ctrl.updateSectorPricing);
router.get('/', ...adminOnly, ctrl.getAllPlans);
router.post('/', ...adminOnly, ctrl.createPlan);
router.put('/:id', ...adminOnly, ctrl.updatePlan);
router.delete('/:id', ...adminOnly, ctrl.deletePlan);

router.get('/subscriptions/stats', ...adminOnly, ctrl.getSubscriptionStats);
router.get('/subscriptions', ...adminOnly, ctrl.getSubscriptions);
router.post('/subscriptions', ...adminOnly, ctrl.assignSubscription);
router.patch('/subscriptions/:id', ...adminOnly, ctrl.updateSubscription);

// Comp / promo overrides — grant a free premium (or any plan) override to an estate
router.post('/subscriptions/comp', ...adminOnly, ctrl.grantComp);
router.delete('/subscriptions/comp/:estateId', ...adminOnly, ctrl.revokeComp);

// Revenue intelligence
router.get('/renewals/upcoming', ...adminOnly, ctrl.getUpcomingRenewals);
router.get('/renewals/failed',   ...adminOnly, ctrl.getFailedRenewals);

module.exports = router;
