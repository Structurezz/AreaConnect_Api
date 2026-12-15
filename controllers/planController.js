const crypto = require('crypto');
const axios = require('axios');
const Plan = require('../models/Plan');
const Subscription = require('../models/Subscription');
const Estate = require('../models/Estate');
const User = require('../models/User');
const { managerQuery } = require('../utils/managers');
const { offersFor, quote, pricingTable, saveSectors } = require('../utils/sectorPricing');
const {
  sendSubscriptionReminderEmail,
  sendCompGiftEmail,
  sendRenewalReceiptEmail,
  sendPlanAssignedEmail,
} = require('../services/emailService');

const PAYSTACK_BASE = 'https://api.paystack.co';
const paystackHeaders = () => ({
  Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`,
  'Content-Type': 'application/json',
});
const genRef = () => `PLAN-${Date.now()}-${Math.random().toString(36).slice(2,8).toUpperCase()}`;

// ── Plans ──────────────────────────────────────────────────────────────────

// Emails the site's manager (multi-site managers included). A delivery
// failure is logged but never blocks the request.
async function emailManager(estateId, send) {
  try {
    const [manager, estate] = await Promise.all([
      User.findOne(managerQuery(estateId)).select('name email'),
      Estate.findById(estateId).select('name'),
    ]);
    if (!manager?.email || !estate) return console.warn(`[plans] no manager email for estate ${estateId}`);
    await send({ to: manager.email, managerName: manager.name, estateName: estate.name });
  } catch (e) {
    console.error('[plans email]', e.message);
  }
}

exports.getPlans = async (req, res) => {
  try {
    const plans = await Plan.find({ isActive: true }).sort({ sortOrder: 1 });
    return res.json({ success: true, data: plans });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

exports.getAllPlans = async (req, res) => {
  try {
    const plans = await Plan.find().sort({ sortOrder: 1 });
    return res.json({ success: true, data: plans });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

exports.createPlan = async (req, res) => {
  try {
    const plan = await Plan.create(req.body);
    return res.status(201).json({ success: true, data: plan });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ success: false, message: 'Slug already exists' });
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

exports.updatePlan = async (req, res) => {
  try {
    const plan = await Plan.findByIdAndUpdate(req.params.id, req.body, { new: true, runValidators: true });
    if (!plan) return res.status(404).json({ success: false, message: 'Plan not found' });
    return res.json({ success: true, data: plan });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

exports.deletePlan = async (req, res) => {
  try {
    await Plan.findByIdAndUpdate(req.params.id, { isActive: false });
    return res.json({ success: true, message: 'Plan deactivated' });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

// ── Subscriptions ──────────────────────────────────────────────────────────

exports.getSubscriptions = async (req, res) => {
  try {
    const subs = await Subscription.find()
      .populate({ path: 'estateId', select: 'name address estateCode city state site.type site.size isActive managerId', populate: { path: 'managerId', select: 'name email phone' } })
      .populate('planId', 'name slug color price features')
      .populate('comp.planId', 'name slug color price')
      .populate('comp.grantedBy', 'name email')
      .populate('updatedBy', 'name')
      .sort({ updatedAt: -1 });
    return res.json({ success: true, data: subs });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

exports.getMySubscription = async (req, res) => {
  try {
    const sub = await Subscription.findOne({ estateId: req.estateId })
      .populate('planId')
      .populate('comp.planId');
    if (!sub) return res.status(404).json({ success: false, message: 'No subscription found' });

    // ── Comp resolution ─────────────────────────────────────────────────
    // If a comp override is active, the client should see the comp plan as
    // their effective plan while still knowing the real underlying plan.
    const compActive = sub.isCompActive();
    const compPlan   = compActive ? sub.comp?.planId : null;
    const basePlan   = sub.planId;

    // Compute days until expiry — comp expiry wins when active
    const expiryDate = compActive && sub.comp?.expiresAt
      ? sub.comp.expiresAt
      : (sub.status === 'trial' ? sub.trialEndsAt : sub.nextBillingDate);
    let daysUntilExpiry = null;
    if (expiryDate) {
      daysUntilExpiry = Math.ceil((new Date(expiryDate) - Date.now()) / 86400000);
    }

    // Send expiry reminder email at 7, 3, 1 day thresholds (once per threshold).
    // Comp overrides are promo/VIP perks — skip reminders while a comp is live.
    const THRESHOLDS = [7, 3, 1];
    if (
      !compActive &&
      daysUntilExpiry != null &&
      daysUntilExpiry > 0 &&
      ['active', 'trial'].includes(sub.status)
    ) {
      const threshold = THRESHOLDS.find(t => daysUntilExpiry <= t && !sub.remindersSent.includes(t));
      if (threshold) {
        try {
          const [manager, estate] = await Promise.all([
            User.findOne({ ...managerQuery(req.estateId) }).select('name email'),
            Estate.findById(req.estateId).select('name'),
          ]);
          if (manager?.email && estate) {
            await sendSubscriptionReminderEmail({
              to: manager.email,
              managerName: manager.name,
              estateName: estate.name,
              daysLeft: daysUntilExpiry,
              sub,
            });
            await Subscription.findByIdAndUpdate(sub._id, { $addToSet: { remindersSent: threshold } });
          }
        } catch (e) {
          console.error('[subscription reminder email]', e.message);
        }
      }
    }

    const subObj = sub.toObject();
    return res.json({
      success: true,
      data: {
        ...subObj,
        daysUntilExpiry,
        // Effective plan the client should treat as "current" (features + limits).
        effectivePlan: compPlan || basePlan,
        isComp: compActive,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

exports.assignSubscription = async (req, res) => {
  try {
    const { estateId, planId, cycle, status, trialDays, notes, billingModel, residentCount } = req.body;

    const plan = await Plan.findById(planId);
    if (!plan) return res.status(404).json({ success: false, message: 'Plan not found' });

    const now = new Date();
    const trialEndsAt = trialDays ? new Date(now.getTime() + trialDays * 86400000) : null;
    const nextBillingDate = new Date(now);
    if (cycle === 'annual') {
      nextBillingDate.setFullYear(nextBillingDate.getFullYear() + 1);
    } else {
      nextBillingDate.setMonth(nextBillingDate.getMonth() + 1);
    }

    const sub = await Subscription.findOneAndUpdate(
      { estateId },
      {
        planId, cycle: cycle || 'monthly',
        billingModel: billingModel || 'flat',
        residentCount: residentCount || 0,
        status: status || (trialDays ? 'trial' : 'active'),
        startDate: now,
        trialEndsAt,
        nextBillingDate,
        notes: notes || '',
        updatedBy: req.user._id,
      },
      { new: true, upsert: true, runValidators: true }
    ).populate('planId').populate('estateId', 'name');

    await emailManager(estateId, (m) => sendPlanAssignedEmail({
      ...m, plan, cycle: sub.cycle, status: sub.status, trialEndsAt, nextBillingDate,
    }));

    return res.json({ success: true, data: sub });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

exports.updateSubscription = async (req, res) => {
  try {
    const { planId, cycle, status, notes, nextBillingDate } = req.body;
    const sub = await Subscription.findByIdAndUpdate(
      req.params.id,
      { planId, cycle, status, notes, nextBillingDate, updatedBy: req.user._id },
      { new: true, runValidators: true }
    ).populate('planId').populate('estateId', 'name estateCode');

    if (!sub) return res.status(404).json({ success: false, message: 'Subscription not found' });
    return res.json({ success: true, data: sub });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

// ── Self-serve upgrade (estate manager) ───────────────────────────────────

// What this site can buy, priced for its sector and size (utils/sectorPricing).
exports.getMyOffers = async (req, res) => {
  try {
    const estate = await Estate.findById(req.estateId).select('site').lean();
    const size = req.query.size != null ? Number(req.query.size) : estate?.site?.size || 0;
    return res.json({ success: true, data: await offersFor(estate?.site?.type, size) });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

// Public: offers for any sector and size (landing page, sign-up).
exports.getPublicOffers = async (req, res) => {
  try {
    return res.json({ success: true, data: await offersFor(req.query.siteType, req.query.size) });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

// Admin: the sector price table (schools, campuses, hotels, hospitals,
// industrial) and saving adjustments to it.
exports.getSectorPricing = async (req, res) => {
  try {
    return res.json({ success: true, data: await pricingTable() });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

exports.updateSectorPricing = async (req, res) => {
  try {
    await saveSectors(req.body?.sectors || req.body, req.user?._id);
    return res.json({ success: true, data: await pricingTable(), message: 'Sector pricing saved' });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Could not save sector pricing' });
  }
};

exports.initializeUpgrade = async (req, res) => {
  try {
    const { planId, billingModel } = req.body;
    const cycle = req.body.cycle === 'annual' ? 'annual' : 'monthly';
    const estateId = req.estateId;

    // Every site except estates is priced by its sector and size. The size
    // the manager declares is saved on the site; we bill whichever is larger
    // of that and what we can count (rooms for hotels, members for campuses).
    const estate = await Estate.findById(estateId).select('site');
    const siteType = estate?.site?.type || 'estate';
    if (siteType !== 'estate') {
      const declared = Math.max(0, Math.round(Number(req.body.size) || estate.site.size || 0));
      if (!declared) return res.status(400).json({ success: false, message: 'Tell us how big your site is first, so we can price it' });
      const counted = siteType === 'hotel' ? await require('../models/Unit').countDocuments({ estateId })
        : ['university', 'school'].includes(siteType) ? await User.countDocuments({ estateId, role: 'resident', isActive: true, householdRole: { $ne: 'member' } }) : 0;
      const size = Math.max(declared, counted);
      if (declared !== estate.site.size) await Estate.updateOne({ _id: estateId }, { $set: { 'site.size': declared } });
      const q = await quote(siteType, req.body.offerKey || planId, size, cycle);
      if (!q) return res.status(400).json({ success: false, message: 'That plan doesn\'t fit your site\'s size: pick another' });
      if (q.offer.free) {
        await Subscription.findOneAndUpdate({ estateId }, { planId: q.offer.planId, cycle, status: 'active', free: true, agreedAmount: 0, offerKey: q.offer.key, startDate: new Date(), nextBillingDate: null, updatedBy: req.user._id }, { upsert: true });
        return res.json({ success: true, free: true, message: `You're on ${q.offer.name}, free` });
      }
      return startPayment(req, res, { estateId, plan: await Plan.findById(q.offer.planId), cycle, billingModel: 'flat', residentCount: 0, amount: q.amount, offerKey: q.offer.key });
    }

    const plan = await Plan.findOne({ _id: planId, isActive: true });
    if (!plan) return res.status(404).json({ success: false, message: 'Plan not found' });

    // Price is always computed here — never from client-sent counts
    let amount, residentCount = 0;
    if (billingModel === 'per_resident') {
      if (!plan.price.perResident) return res.status(400).json({ success: false, message: 'Per-resident pricing not available for this plan' });
      residentCount = Math.max(1, await User.countDocuments({ estateId, role: 'resident', isActive: true, householdRole: { $ne: 'member' } }));
      amount = residentCount * plan.price.perResident * (cycle === 'annual' ? 12 : 1);
    } else {
      amount = cycle === 'annual' ? plan.price.annual : plan.price.monthly;
    }

    // A ₦0 price means "contact sales" (e.g. Enterprise), not a free plan
    if (!amount || amount <= 0) {
      return res.status(400).json({ success: false, message: 'This plan is arranged with our team — please contact us to switch to it.' });
    }

    return startPayment(req, res, { estateId, plan, cycle, billingModel, residentCount, amount, offerKey: '' });
  } catch (err) {
    console.error('[Plan upgrade init]', err.response?.data || err.message);
    return res.status(500).json({ success: false, message: 'Failed to initialize upgrade' });
  }
};

async function startPayment(req, res, { estateId, plan, cycle, billingModel, residentCount, amount, offerKey }) {
  const planId = plan._id;
  try {
    if (!process.env.PAYSTACK_SECRET_KEY) {
      return res.status(503).json({ success: false, message: 'Payment gateway not configured' });
    }

    const reference = genRef();
    const origin = req.headers.origin || process.env.CLIENT_URL || 'http://localhost:5173';
    const callbackUrl = `${origin}/upgrade?ref=${reference}`;

    const { data } = await axios.post(`${PAYSTACK_BASE}/transaction/initialize`, {
      email: req.user.email,
      amount: amount * 100,
      reference,
      callback_url: callbackUrl,
      metadata: {
        type: 'plan_upgrade',
        estateId: estateId.toString(),
        planId: plan._id.toString(),
        planName: plan.name,
        cycle,
        billingModel: billingModel || 'flat',
        residentCount,
        amount,
        offerKey: offerKey || '',
        managerId: req.user._id.toString(),
      },
    }, { headers: paystackHeaders() });

    // Store pending reference on subscription
    await Subscription.findOneAndUpdate(
      { estateId },
      { pendingRef: reference, pendingPlanId: planId, pendingCycle: cycle, pendingAmount: amount, pendingOffer: offerKey || '' },
      { upsert: true }
    );

    return res.json({ success: true, data: { authorizationUrl: data.data.authorization_url, reference } });
  } catch (err) {
    console.error('[Plan upgrade init]', err.response?.data || err.message);
    return res.status(500).json({ success: false, message: 'Failed to initialize upgrade' });
  }
}

exports.verifyUpgrade = async (req, res) => {
  try {
    const { reference } = req.params;

    if (!process.env.PAYSTACK_SECRET_KEY) {
      return res.status(503).json({ success: false, message: 'Gateway not configured' });
    }

    if (!/^[A-Za-z0-9_-]{6,100}$/.test(String(reference))) return res.status(400).json({ success: false, message: 'Invalid reference' });

    // Already applied (e.g. the page was refreshed) — don't extend again
    const current = await Subscription.findOne({ estateId: req.estateId }).populate('planId');
    if (current?.lastRenewalReference === reference) return res.json({ success: true, data: current });
    // Only the reference this estate started can be verified, once
    if (!current || current.pendingRef !== reference) return res.status(400).json({ success: false, message: 'This payment does not belong to your pending upgrade' });

    const { data } = await axios.get(`${PAYSTACK_BASE}/transaction/verify/${encodeURIComponent(reference)}`, { headers: paystackHeaders() });
    if (data.data.status !== 'success') {
      return res.status(400).json({ success: false, message: 'Payment not successful' });
    }

    const meta = data.data.metadata || {};
    if (String(meta.estateId) !== String(req.estateId)) return res.status(400).json({ success: false, message: 'Payment does not match this estate' });
    const estateId      = req.estateId;
    const planId        = meta.planId;
    const cycle         = meta.cycle === 'annual' ? 'annual' : 'monthly';
    const billingModel  = meta.billingModel || 'flat';
    const residentCount = Number(meta.residentCount) || 0;

    const plan = await Plan.findById(planId);
    if (!plan) return res.status(404).json({ success: false, message: 'Plan not found' });
    // The amount actually paid must cover what was asked for
    const expected = Number(current.pendingAmount || meta.amount || 0);
    if (!expected || data.data.currency !== 'NGN' || Number(data.data.amount) < expected * 100) {
      return res.status(400).json({ success: false, message: 'Payment amount does not match the plan' });
    }

    const now = new Date();
    const next = new Date(now);
    cycle === 'annual' ? next.setFullYear(next.getFullYear() + 1) : next.setMonth(next.getMonth() + 1);

    // Snapshot the Paystack authorization so the auditor can recurring-charge later
    const auth = data.data.authorization || {};
    const customer = data.data.customer || {};
    const paystackAuth = {
      authorizationCode: auth.authorization_code || '',
      customerCode:      customer.customer_code || '',
      customerEmail:     customer.email || data.data.customer?.email || '',
      cardLast4:         auth.last4 || '',
      cardBrand:         auth.card_type || auth.brand || '',
      bank:              auth.bank || '',
      channel:           auth.channel || '',
      reusable:          !!auth.reusable,
      savedAt:           auth.authorization_code ? now : null,
    };

    const sub = await Subscription.findOneAndUpdate(
      { estateId, pendingRef: reference },
      {
        planId, cycle, billingModel, residentCount, status: 'active',
        startDate: now, nextBillingDate: next,
        // Sector-priced sites keep paying the price they agreed to.
        agreedAmount: current.pendingOffer ? expected : null, offerKey: current.pendingOffer || '', free: false,
        paystackAuth,
        renewalAttempts: 0,
        lastRenewalError: '',
        lastSuccessfulRenewalAt: now,
        lastRenewalReference: reference,
        remindersSent: [],
        $unset: { pendingRef: '', pendingPlanId: '', pendingCycle: '', pendingAmount: '', pendingOffer: '' },
        updatedBy: req.user._id,
      },
      { new: true }
    ).populate('planId');
    // A concurrent request already used this reference
    if (!sub) return res.json({ success: true, data: await Subscription.findOne({ estateId }).populate('planId') });

    await emailManager(estateId, (m) => sendRenewalReceiptEmail({
      ...m, plan, cycle, amount: Number(data.data.amount) / 100, reference,
      cardLast4: auth.last4, cardBrand: auth.card_type || auth.brand, nextBillingDate: next, isNew: true,
    }));

    return res.json({ success: true, data: sub });
  } catch (err) {
    console.error('[Plan upgrade verify]', err.response?.data || err.message);
    return res.status(500).json({ success: false, message: 'Verification failed' });
  }
};

// ── Comp / promo overrides (super admin only) ─────────────────────────────
// Grants an estate free access to a specific plan (typically Premium) for
// marketing promos, VIP comps, beta testers, etc. Overrides billing without
// touching the underlying `planId`. If a comp is already active, this
// updates it.
exports.grantComp = async (req, res) => {
  try {
    const { estateId, planId, reason, expiresAt, cycle } = req.body;
    if (!estateId || !planId) {
      return res.status(400).json({ success: false, message: 'estateId and planId are required' });
    }

    const [estate, plan] = await Promise.all([
      // Pull enough fields for the invoice PDF header + body
      Estate.findById(estateId).select('_id name estateCode address logoUrl'),
      Plan.findById(planId),  // keep full plan for price snapshot on the gift email
    ]);
    if (!estate) return res.status(404).json({ success: false, message: 'Estate not found' });
    if (!plan)   return res.status(404).json({ success: false, message: 'Plan not found' });

    // Normalise expiresAt: null, undefined, '' or 'never' => never expires.
    let expiry = null;
    if (expiresAt && expiresAt !== 'never') {
      const d = new Date(expiresAt);
      if (isNaN(d.getTime())) {
        return res.status(400).json({ success: false, message: 'Invalid expiresAt' });
      }
      if (d <= new Date()) {
        return res.status(400).json({ success: false, message: 'expiresAt must be in the future' });
      }
      expiry = d;
    }

    const sub = await Subscription.findOneAndUpdate(
      { estateId },
      {
        // Keep underlying planId if present; comp sits on top.
        status: 'active',
        'comp.isActive':  true,
        'comp.planId':    plan._id,
        'comp.reason':    reason || '',
        'comp.expiresAt': expiry,
        'comp.grantedBy': req.user._id,
        'comp.grantedAt': new Date(),
        updatedBy: req.user._id,
      },
      { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
    )
      .populate('estateId', 'name estateCode')
      .populate('planId', 'name slug color price')
      .populate('comp.planId', 'name slug color price')
      .populate('comp.grantedBy', 'name email');

    // Fire the gift email with a PDF receipt attached — don't let a
    // delivery failure block the grant.
    try {
      const manager = await User.findOne({ ...managerQuery(estateId) }).select('name email phone');
      if (!manager?.email) console.warn(`[grantComp] no manager email for estate ${estateId}`);
      if (manager?.email) {
        const addressStr = typeof estate.address === 'string'
          ? estate.address
          : [estate.address?.street, estate.address?.city, estate.address?.state].filter(Boolean).join(', ');
        await sendCompGiftEmail({
          to:             manager.email,
          managerName:    manager.name,
          managerPhone:   manager.phone,
          estateName:     estate.name,
          estateCode:     estate.estateCode,
          estateAddress:  addressStr,
          estateLogoUrl:  estate.logoUrl,
          plan,
          cycle:          cycle === 'annual' ? 'annual' : 'monthly',
          reason:         reason || '',
          expiresAt:      expiry,
          grantedByName:  req.user.name,
        });
      }
    } catch (e) {
      console.error('[grantComp email]', e.message);
    }

    return res.json({ success: true, data: sub });
  } catch (err) {
    console.error('[grantComp]', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

exports.revokeComp = async (req, res) => {
  try {
    const { estateId } = req.params;
    const sub = await Subscription.findOne({ estateId });
    if (!sub) return res.status(404).json({ success: false, message: 'Subscription not found' });

    sub.comp = {
      isActive:  false,
      planId:    null,
      reason:    '',
      expiresAt: null,
      grantedBy: null,
      grantedAt: null,
    };
    sub.updatedBy = req.user._id;
    await sub.save();

    const populated = await Subscription.findById(sub._id)
      .populate('estateId', 'name estateCode')
      .populate('planId', 'name slug color price');

    return res.json({ success: true, data: populated });
  } catch (err) {
    console.error('[revokeComp]', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

// ── Paystack webhook ──────────────────────────────────────────────────────
// Paystack posts events (charge.success, invoice.payment_failed, etc.) to
// this endpoint. We HMAC-verify with the secret key, then act on charge
// successes — handy as a safety net alongside the daily auditor so a
// recurring charge the auditor fired updates the sub immediately.
exports.paystackWebhook = async (req, res) => {
  try {
    if (!process.env.PAYSTACK_SECRET_KEY) return res.status(200).end();

    // req.rawBody is set by the plans route for this handler only
    const rawBody = req.rawBody || JSON.stringify(req.body || {});
    const hash = crypto
      .createHmac('sha512', process.env.PAYSTACK_SECRET_KEY)
      .update(rawBody)
      .digest('hex');

    if (hash !== req.headers['x-paystack-signature']) {
      return res.status(401).json({ success: false, message: 'Invalid signature' });
    }

    const event = req.body;
    if (!event || !event.event) return res.status(200).end();

    // Resident call-credit top-ups (idempotent on the Paystack reference).
    if (event.event === 'charge.success' && event.data?.metadata?.type === 'credit_topup') {
      try {
        const { settleTopup } = require('./callController');
        await settleTopup(event.data);
      } catch (e) { console.error('[webhook credit_topup]', e.message); }
      return res.status(200).end();
    }

    // Marketplace purchases → escrow (idempotent on the Paystack reference).
    if (event.event === 'charge.success' && event.data?.metadata?.type === 'marketplace_order') {
      try {
        await require('../services/marketplaceEscrow').settleOrder(event.data);
      } catch (e) { console.error('[webhook marketplace_order]', e.message); }
      return res.status(200).end();
    }

    // Manager withdrawals — finalise the Withdrawal doc from the transfer outcome
    if (['transfer.success', 'transfer.failed', 'transfer.reversed'].includes(event.event)) {
      try {
        const paymentCtrl = require('./paymentController');
        const reference = event.data?.reference;
        if (reference) {
          await paymentCtrl.settleWithdrawalByReference(reference, event.event);
        }
      } catch (e) {
        console.error('[paystackWebhook withdrawal]', e.message);
      }
      return res.status(200).end();
    }

    // We only care about successful charges
    if (event.event !== 'charge.success') return res.status(200).end();

    const meta = event.data?.metadata || {};

    // Branch 1 — levy payments. Resident checkouts carry metadata.paymentId
    // (set in paymentController.initializePayment). Settle the Payment doc
    // via the shared helper so the webhook does the same work as the
    // resident-callback verify route (status→paid, wallet credit, socket +
    // email notifications). Idempotent inside the helper.
    if (meta.paymentId) {
      try {
        const paymentCtrl = require('./paymentController');
        const reference = event.data?.reference;
        if (reference) await paymentCtrl.settlePaymentByReference(reference);
      } catch (e) {
        console.error('[paystackWebhook levy]', e.message);
      }
      return res.status(200).end();
    }

    // Branch 2 — plan upgrade/renewal (existing flow)
    if (meta.type !== 'plan_upgrade' && meta.type !== 'plan_renewal') {
      return res.status(200).end();
    }

    const estateId = meta.estateId;
    const planId   = meta.planId;
    const cycle    = meta.cycle || 'monthly';
    if (!estateId || !planId) return res.status(200).end();

    const sub = await Subscription.findOne({ estateId });
    if (!sub) return res.status(200).end();

    // Idempotency — don't double-apply if we already processed this reference
    const reference = event.data?.reference;
    if (reference && sub.lastRenewalReference === reference) return res.status(200).end();

    const plan = await Plan.findById(planId);
    if (!plan) return res.status(200).end();

    const now = new Date();
    const next = new Date(now);
    cycle === 'annual' ? next.setFullYear(next.getFullYear() + 1) : next.setMonth(next.getMonth() + 1);

    // Snapshot auth for future recurring charges
    const auth = event.data?.authorization || {};
    if (auth.authorization_code) {
      sub.paystackAuth = {
        authorizationCode: auth.authorization_code,
        customerCode:      event.data?.customer?.customer_code || sub.paystackAuth?.customerCode || '',
        customerEmail:     event.data?.customer?.email || sub.paystackAuth?.customerEmail || '',
        cardLast4:         auth.last4 || sub.paystackAuth?.cardLast4 || '',
        cardBrand:         auth.card_type || auth.brand || sub.paystackAuth?.cardBrand || '',
        bank:              auth.bank || sub.paystackAuth?.bank || '',
        channel:           auth.channel || sub.paystackAuth?.channel || '',
        reusable:          !!auth.reusable,
        savedAt:           now,
      };
    }

    sub.planId = plan._id;
    sub.cycle  = cycle;
    sub.status = 'active';
    if (meta.offerKey) Object.assign(sub, { agreedAmount: Number(meta.amount) || sub.agreedAmount, offerKey: meta.offerKey, free: false });
    sub.startDate = sub.startDate || now;
    sub.nextBillingDate = next;
    sub.renewalAttempts = 0;
    sub.lastRenewalError = '';
    sub.lastRenewalReference = reference || sub.lastRenewalReference;
    sub.lastSuccessfulRenewalAt = now;
    sub.remindersSent = [];
    await sub.save();

    // Receipt for the first payment and for renewals. Each reference is
    // applied once (here or in verifyUpgrade), so only one receipt goes out.
    await emailManager(estateId, (m) => sendRenewalReceiptEmail({
      ...m, plan, cycle, amount: (event.data?.amount || 0) / 100, reference,
      cardLast4: auth.last4, cardBrand: auth.card_type || auth.brand, nextBillingDate: next,
      isNew: meta.type === 'plan_upgrade',
    }));

    return res.status(200).json({ received: true });
  } catch (err) {
    console.error('[paystackWebhook]', err.message);
    // Always 200 to prevent Paystack from retrying when WE have the bug
    return res.status(200).end();
  }
};

exports.getSubscriptionStats = async (req, res) => {
  try {
    const now = new Date();
    const in7Days  = new Date(now.getTime() + 7  * 86400000);
    const last30d  = new Date(now.getTime() - 30 * 86400000);

    // A sub is "comp live" when the comp flag is on AND it hasn't expired.
    const compLiveMatch = {
      'comp.isActive': true,
      'comp.planId':   { $ne: null },
      $or: [
        { 'comp.expiresAt': null },
        { 'comp.expiresAt': { $gt: now } },
      ],
    };

    // The demo site (utils/demoSite) is left out unless ?includeDemo=1.
    const { notDemo, includeDemo } = require('../utils/demoSite');
    const nd = includeDemo(req) ? {} : await notDemo('estateId');

    const [
      total, active, trial, expired, cancelled, suspended,
      activeComp,
      cancelled30d,
    ] = await Promise.all([
      Subscription.countDocuments(nd),
      Subscription.countDocuments({ status: 'active', ...nd }),
      Subscription.countDocuments({ status: 'trial' }),
      Subscription.countDocuments({ status: 'expired' }),
      Subscription.countDocuments({ status: 'cancelled' }),
      Subscription.countDocuments({ status: 'suspended' }),
      Subscription.countDocuments({ status: 'active', ...compLiveMatch, ...nd }),
      Subscription.countDocuments({
        status: { $in: ['cancelled', 'expired'] },
        updatedAt: { $gte: last30d },
      }),
    ]);

    // ── MRR split: paid vs comp ─────────────────────────────────────────
    // A sub counts as paid revenue only when it's active AND no live comp.
    const compActiveExpr = {
      $and: [
        { $eq: ['$comp.isActive', true] },
        { $ne: ['$comp.planId', null] },
        {
          $or: [
            { $eq: ['$comp.expiresAt', null] },
            { $gt: ['$comp.expiresAt', now] },
          ],
        },
      ],
    };
    const monthlyFromPlan = {
      $cond: [
        { $eq: ['$cycle', 'monthly'] },
        { $ifNull: ['$plan.price.monthly', 0] },
        { $divide: [{ $ifNull: ['$plan.price.annual', 0] }, 12] },
      ],
    };

    const [paidMrrRow, compMrrRow] = await Promise.all([
      // PAID MRR — active, no live comp, use billed planId
      Subscription.aggregate([
        { $match: { status: 'active' } },
        { $lookup: { from: 'plans', localField: 'planId', foreignField: '_id', as: 'plan' } },
        { $unwind: '$plan' },
        { $match: { $expr: { $not: compActiveExpr } } },
        { $group: { _id: null, mrr: { $sum: monthlyFromPlan } } },
      ]),
      // COMP MRR — active with live comp, use the comp plan's price (what we
      // would have billed had they not been gifted — "foregone MRR").
      Subscription.aggregate([
        { $match: { status: 'active', ...compLiveMatch, ...nd } },
        { $lookup: { from: 'plans', localField: 'comp.planId', foreignField: '_id', as: 'plan' } },
        { $unwind: '$plan' },
        { $group: { _id: null, mrr: { $sum: monthlyFromPlan } } },
      ]),
    ]);
    const paidMrr = Math.round(paidMrrRow[0]?.mrr || 0);
    const compMrr = Math.round(compMrrRow[0]?.mrr || 0);

    // ── Trial pipeline value ───────────────────────────────────────────
    const trialPipelineRow = await Subscription.aggregate([
      { $match: { status: 'trial' } },
      { $lookup: { from: 'plans', localField: 'planId', foreignField: '_id', as: 'plan' } },
      { $unwind: '$plan' },
      { $group: { _id: null, mrr: { $sum: monthlyFromPlan } } },
    ]);
    const trialPipelineMrr = Math.round(trialPipelineRow[0]?.mrr || 0);

    // ── Upcoming renewals (next 7 days) + failed renewal queue ─────────
    const [renewalsDue7d, failedRenewalCount] = await Promise.all([
      Subscription.countDocuments({
        status: 'active',
        nextBillingDate: { $lte: in7Days, $gte: now },
      }),
      Subscription.countDocuments({
        $and: [
          { renewalAttempts: { $gt: 0 } },
          { lastRenewalError: { $exists: true, $ne: '' } },
          { status: { $in: ['active', 'expired'] } },
        ],
      }),
    ]);

    // ── byPlan: with paid vs comp split per plan ───────────────────────
    const byPlan = await Subscription.aggregate([
      { $match: { status: { $in: ['active', 'trial'] } } },
      {
        $addFields: {
          _isComp: {
            $and: [
              { $eq: ['$comp.isActive', true] },
              { $ne: ['$comp.planId', null] },
              {
                $or: [
                  { $eq: ['$comp.expiresAt', null] },
                  { $gt: ['$comp.expiresAt', now] },
                ],
              },
            ],
          },
        },
      },
      {
        $group: {
          _id: { planId: '$planId', isComp: '$_isComp' },
          count: { $sum: 1 },
        },
      },
      { $lookup: { from: 'plans', localField: '_id.planId', foreignField: '_id', as: 'plan' } },
      { $unwind: '$plan' },
      {
        $group: {
          _id: '$_id.planId',
          name:  { $first: '$plan.name' },
          color: { $first: '$plan.color' },
          slug:  { $first: '$plan.slug' },
          paid: { $sum: { $cond: ['$_id.isComp', 0, '$count'] } },
          comp: { $sum: { $cond: ['$_id.isComp', '$count', 0] } },
          count:{ $sum: '$count' },
        },
      },
      { $project: { _id: 0, planId: '$_id', name: 1, color: 1, slug: 1, paid: 1, comp: 1, count: 1 } },
    ]);

    return res.json({
      success: true,
      data: {
        total, active, trial, expired, cancelled, suspended,
        activeComp,
        cancelled30d,
        // Keep `mrr` for backwards compat with any older client (= paid only now).
        mrr: paidMrr,
        mrrPaid: paidMrr,
        mrrComp: compMrr,                 // "foregone MRR"
        mrrTotal: paidMrr + compMrr,
        trialPipelineMrr,
        renewalsDue7d,
        failedRenewalCount,
        byPlan,
      },
    });
  } catch (err) {
    console.error('[getSubscriptionStats]', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

// GET /api/plans/renewals/upcoming — admin
exports.getUpcomingRenewals = async (req, res) => {
  try {
    const now = new Date();
    const days = Math.min(Math.max(Number(req.query.days) || 7, 1), 90);
    const until = new Date(now.getTime() + days * 86400000);
    const items = await Subscription.find({
      status: 'active',
      nextBillingDate: { $gte: now, $lte: until },
      'comp.isActive': { $ne: true },
    })
      .populate('estateId', 'name estateCode')
      .populate('planId', 'name slug color price')
      .sort({ nextBillingDate: 1 })
      .limit(50)
      .lean();
    return res.json({ success: true, data: items });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

// GET /api/plans/renewals/failed — admin
exports.getFailedRenewals = async (req, res) => {
  try {
    const items = await Subscription.find({
      renewalAttempts: { $gt: 0 },
      lastRenewalError: { $exists: true, $ne: '' },
      status: { $in: ['active', 'expired'] },
    })
      .populate('estateId', 'name estateCode')
      .populate('planId', 'name slug color price')
      .sort({ lastRenewalAttemptAt: -1 })
      .limit(50)
      .lean();
    return res.json({ success: true, data: items });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};
