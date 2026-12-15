const bcrypt = require('bcryptjs');
const { stayBlock } = require('../utils/stays');
const { normType } = require('../utils/siteTypes');
const { locationFor } = require('../services/geocoding');
const siteWording = require('../utils/siteWording');
// "assigned to a unit in this estate" in the site's own words
const noUnitMessage = async (user) => siteWording.reword(NO_UNIT_MESSAGE, await siteWording.siteTypeOf(user.estateId).catch(() => 'estate'));
const crypto = require('crypto');
const User = require('../models/User');
const { isUnassignedResident, NO_UNIT_MESSAGE } = require('../middleware/auth');
const Estate = require('../models/Estate');
const Unit = require('../models/Unit');
const Plan = require('../models/Plan');
const Subscription = require('../models/Subscription');
const PasswordResetRequest = require('../models/PasswordResetRequest');
const { generateAccessToken, generateRefreshToken, verifyRefreshToken } = require('../services/tokenService');
const { emitNotification } = require('../services/socketService');
const campaignController = require('./campaignController');
const emailService = require('../services/emailService');
const { managerQuery } = require('../utils/managers');

// The apps (admin., manager., areamates. on area-connector.com) call the API
// on another site, so a 'strict' cookie was never sent with a refresh: every
// session died when the 15-minute access token ran out. The cookie is now
// cross-site, and the refresh token also comes back in the response body so
// apps can keep it themselves (browsers that block third-party cookies).
const COOKIE_OPTS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
  maxAge: 30 * 24 * 60 * 60 * 1000,
};

// One device at a time: signing in starts a new session (a new sid in the
// access token and a new refresh token) and the previous device is signed
// out on its next request (middleware/auth: SIGNED_IN_ELSEWHERE).
const newSession = (user) => { user.sessionId = require('crypto').randomBytes(12).toString('hex'); return user.sessionId; };
function addSession(user, token) {
  user.refreshToken = token;
  user.refreshTokens = [];
}
const hasSession = (user, token) => Boolean(token) && user.refreshToken === token;
const tokenFrom = (req) => req.body?.refreshToken || req.cookies?.refreshToken;

async function notifyManagersOfWaitingGuard(user, estate) {
  const { sendToUser } = require('../services/pushService');
  const managers = await User.find({ ...managerQuery(user.estateId), isActive: true }).select('_id');
  managers.forEach((m) => sendToUser(m._id, { title: 'New guard waiting for approval', body: `${user.name} signed up as security with the estate code. Approve them on the Guards page if they work for you.`, url: '/guards', tag: `guard-${user._id}` }).catch(() => {}));
}

async function notifyManagersOfWaitingResident(user, estate) {
  const { sendToUser } = require('../services/pushService');
  const { sendManagerNotificationEmail } = require('../services/emailService');
  const managers = await User.find({ ...managerQuery(user.estateId), isActive: true }).select('name email');
  const esc = (v) => String(v || '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
  managers.forEach((m) => {
    sendToUser(m._id, { title: 'New resident waiting for a unit', body: `${user.name} joined with the estate code — assign them to their unit so they can sign in.`, url: '/residents?filter=no_unit', tag: `no-unit-${user._id}` }).catch(() => {});
    if (m.email) {
      sendManagerNotificationEmail({
        to: m.email, managerName: m.name, estateName: estate?.name || 'Your estate', type: 'new_resident',
        title: `${esc(user.name)} is waiting for a unit`,
        body: `${esc(user.name)} (${esc(user.email)}) joined with your estate code. They can't sign in until you assign them to their unit on the Residents page.`,
      }).catch((e) => console.error('[waiting resident email]', e.message));
    }
  });
}

exports.register = async (req, res) => {
  try {
    const { name, email, phone, password, role, estateCode, estateName, estateAddress, billingModel, cycle, planSlug } = req.body;

    const exists = await User.findOne({ email });
    if (exists) {
      return res.status(409).json({ success: false, message: 'Email already registered' });
    }

    let estateId = null;
    let estateData = null;

    if (role === 'estate_manager') {
      if (!estateName || !estateAddress) {
        return res.status(400).json({ success: false, message: 'Estate name and address are required' });
      }

      const passwordHash = await bcrypt.hash(password, 12);
      const user = await User.create({ name, email, phone, passwordHash, role: 'estate_manager' });

      // Create estate and link manager
      const location = await locationFor(estateAddress, req.body.estateLocation);
      const siteSize = Math.max(0, Math.round(Number(req.body.siteSize) || 0));
      const estate = await Estate.create({ name: estateName, address: estateAddress, managerId: user._id, location, site: { type: normType(req.body.siteType), size: siteSize } });
      user.estateId = estate._id;
      user.managedEstates = [estate._id];
      const accessToken = generateAccessToken(user._id, user.role, estate._id, newSession(user));
      const refreshToken = generateRefreshToken(user._id);
      addSession(user, refreshToken);
      await user.save();

      // Schools, campuses, hotels, hospitals and industrial sites: priced by
      // sector and size (utils/sectorPricing). A school on the free Starter
      // is simply active; everyone else starts a 14-day trial of their offer.
      const sector = estate.site.type !== 'estate' ? await require('../utils/sectorPricing').offersFor(estate.site.type, siteSize) : null;
      const offer = sector && (sector.offers.find((o) => o.fits !== false && (o.key === req.body.offerKey || o.planSlug === planSlug)) || sector.offers.find((o) => o.fits !== false && !o.free) || sector.offers.find((o) => o.fits !== false));
      if (offer) {
        const trialEndsAt = new Date(Date.now() + 14 * 86400000);
        await Subscription.create({
          estateId: estate._id, planId: offer.planId, billingModel: 'flat', cycle: cycle === 'annual' ? 'annual' : 'monthly',
          offerKey: offer.key, startDate: new Date(),
          ...(offer.free ? { status: 'active', free: true, agreedAmount: 0, nextBillingDate: null } : { status: 'trial', trialEndsAt, nextBillingDate: trialEndsAt }),
        });
      }
      // Estates: 14-day trial on the chosen plan (fall back through growth → starter → any active plan)
      const slug = planSlug || 'growth';
      const chosenPlan = await Plan.findOne({ slug, isActive: true })
        || await Plan.findOne({ slug: 'growth', isActive: true })
        || await Plan.findOne({ slug: 'starter', isActive: true })
        || await Plan.findOne({ isActive: true }).sort({ sortOrder: 1 });
      if (chosenPlan && !offer) {
        const trialEndsAt = new Date(Date.now() + 14 * 86400000);
        await Subscription.create({
          estateId: estate._id,
          planId: chosenPlan._id,
          billingModel: billingModel || 'flat',
          cycle: cycle || 'monthly',
          status: 'trial',
          trialEndsAt,
          nextBillingDate: trialEndsAt,
          startDate: new Date(),
        });
      }

      require('../services/socketService').emitPlatform('estate_signup', estate._id, { name: estate.name, manager: user.name });
      require('./onboardingController').markInviteAccepted({ token: req.body.inviteToken, email, userId: user._id, estateId: estate._id }).catch(() => {});
      res.cookie('refreshToken', refreshToken, COOKIE_OPTS);
      campaignController.onUserSignup(user).catch(() => {});
      return res.status(201).json({
        success: true,
        message: 'Registration successful',
        data: { user: user.toSafeObject(), accessToken, refreshToken, estate },
      });
    }

    // Only these roles can sign themselves up (super_admin never)
    if (role && !['resident', 'security'].includes(role)) {
      return res.status(400).json({ success: false, message: 'Invalid role' });
    }

    // Resident / security — require estate code
    if (!role || role === 'resident' || role === 'security') {
      if (!estateCode) {
        return res.status(400).json({ success: false, message: 'Estate code required for this role' });
      }
      const estate = await Estate.findOne({ estateCode: estateCode.toUpperCase() });
      if (!estate) {
        return res.status(404).json({ success: false, message: 'Invalid estate code' });
      }
      estateId = estate._id;
      estateData = estate;
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const user = await User.create({
      name, email, phone,
      passwordHash,
      role: role === 'security' ? 'security' : 'resident',
      estateId,
      // A guard who signs up with the estate code waits for the manager to
      // approve them (Guards page → Activate) — the code alone must never
      // grant gate access to resident data.
      isActive: role !== 'security',
    });

    if (user.role === 'security') {
      notifyManagersOfWaitingGuard(user, estateData).catch((e) => console.error('[waiting guard]', e.message));
      return res.status(201).json({
        success: true,
        pendingApproval: true,
        message: `Account created. ${estateData?.name || 'Your estate'}'s manager needs to approve you before you can sign in — we've let them know.`,
        data: { user: user.toSafeObject(), estate: { name: estateData?.name } },
      });
    }

    // Residents who join with the estate code have no unit yet, so they can't
    // sign in until a manager assigns one. Tell the managers they're waiting.
    if (isUnassignedResident(user)) {
      notifyManagersOfWaitingResident(user, estateData).catch((e) => console.error('[waiting resident]', e.message));
      campaignController.onUserSignup(user).catch(() => {});
      return res.status(201).json({
        success: true,
        pendingUnit: true,
        message: `Account created. ${estateData?.name || 'Your estate'}'s manager needs to add you to your unit before you can sign in — we've let them know.`,
        data: { user: user.toSafeObject(), estate: { name: estateData?.name } },
      });
    }

    const accessToken = generateAccessToken(user._id, user.role, user.estateId, newSession(user));
    const refreshToken = generateRefreshToken(user._id);
    addSession(user, refreshToken);
    await user.save();

    res.cookie('refreshToken', refreshToken, COOKIE_OPTS);
    campaignController.onUserSignup(user).catch(() => {});
    return res.status(201).json({
      success: true,
      message: 'Registration successful',
      data: { user: user.toSafeObject(), accessToken, refreshToken, estate: estateData },
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

exports.login = async (req, res) => {
  try {
    const { email, password } = req.body;

    const user = await User.findOne({ email });
    if (!user) {
      return res.status(401).json({ success: false, message: 'Invalid credentials' });
    }

    const valid = await user.comparePassword(password);
    if (!valid) {
      return res.status(401).json({ success: false, message: 'Invalid credentials' });
    }
    // Hotel guests outside their stay get told why (after the password check)
    const stay = user.role === 'resident' && stayBlock(user);
    if (stay) return res.status(stay.status === 401 ? 403 : stay.status).json({ success: false, code: stay.code, message: stay.message });
    if (!user.isActive) {
      return res.status(401).json({ success: false, message: 'Invalid credentials' });
    }
    if (isUnassignedResident(user)) {
      return res.status(403).json({ success: false, code: 'NO_UNIT', message: await noUnitMessage(user) });
    }

    const accessToken = generateAccessToken(user._id, user.role, user.estateId, newSession(user));
    const refreshToken = generateRefreshToken(user._id);

    addSession(user, refreshToken);
    user.lastSeen = new Date();
    await user.save();

    res.cookie('refreshToken', refreshToken, COOKIE_OPTS);

    let estateData = null;
    if (user.estateId) {
      estateData = await Estate.findById(user.estateId).select('name estateCode logoUrl site');
    }

    const populatedUser = await User.findById(user._id)
      .populate('unitId', 'unitNumber block type')
      .populate('householdHead', 'name profilePhoto')
      .populate('estateId', 'name estateCode logoUrl site');

    return res.json({
      success: true,
      message: 'Login successful',
      data: { user: populatedUser.toSafeObject(), accessToken, refreshToken, estate: estateData },
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

exports.refresh = async (req, res) => {
  try {
    const token = tokenFrom(req);
    if (!token) {
      return res.status(401).json({ success: false, message: 'No refresh token' });
    }

    const decoded = verifyRefreshToken(token);
    const user = await User.findById(decoded.userId);

    if (!user || !hasSession(user, token)) {
      return res.status(401).json({ success: false, message: 'Invalid refresh token' });
    }
    const stay = user.role === 'resident' && stayBlock(user);
    if (stay) return res.status(401).json({ success: false, code: stay.code, message: stay.message });
    if (isUnassignedResident(user)) {
      return res.status(403).json({ success: false, code: 'NO_UNIT', message: await noUnitMessage(user) });
    }

    const accessToken = generateAccessToken(user._id, user.role, user.estateId, user.sessionId);
    return res.json({ success: true, data: { accessToken } });
  } catch (err) {
    return res.status(401).json({ success: false, message: 'Refresh token expired' });
  }
};

exports.logout = async (req, res) => {
  try {
    const token = tokenFrom(req);
    if (token) {
      await User.updateOne({ refreshToken: token }, { $set: { refreshToken: null, sessionId: null } });
    }
    res.clearCookie('refreshToken');
    return res.json({ success: true, message: 'Logged out' });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

exports.getMe = async (req, res) => {
  try {
    const user = await User.findById(req.user._id)
      .populate('estateId', 'name estateCode logoUrl settings site')
      .populate('managedEstates', 'name estateCode logoUrl isActive')
      .populate('unitId', 'unitNumber block type')
      .populate('householdHead', 'name profilePhoto');
    return res.json({ success: true, data: user.toSafeObject() });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

exports.updateProfile = async (req, res) => {
  try {
    const { name, phone, profilePhoto, isDiscoverable } = req.body;
    const update = {};
    if (typeof name === 'string' && name.trim()) update.name = name.trim();
    if (typeof phone === 'string') update.phone = phone.trim();
    if (typeof isDiscoverable === 'boolean') update.isDiscoverable = isDiscoverable;
    if (typeof profilePhoto === 'string') {
      // Accept a data URL, an https URL, or empty string (to clear)
      if (profilePhoto === '' || /^(data:image\/(png|jpe?g|webp|gif);base64,|https?:\/\/)/i.test(profilePhoto)) {
        // Cap base64 payload at ~200KB after encoding to prevent bloating the doc
        if (profilePhoto.startsWith('data:') && profilePhoto.length > 280000) {
          return res.status(400).json({ success: false, message: 'Avatar too large. Please choose a smaller image.' });
        }
        update.profilePhoto = profilePhoto;
      } else {
        return res.status(400).json({ success: false, message: 'Invalid profile photo format' });
      }
    }

    if (Object.keys(update).length === 0) {
      return res.status(400).json({ success: false, message: 'No changes provided' });
    }

    const user = await User.findByIdAndUpdate(req.user._id, update, { new: true })
      .populate('estateId', 'name estateCode logoUrl settings')
      .populate('managedEstates', 'name estateCode logoUrl isActive')
      .populate('unitId', 'unitNumber block type')
      .populate('householdHead', 'name profilePhoto');

    return res.json({ success: true, data: user.toSafeObject() });
  } catch (err) {
    console.error('updateProfile error', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

exports.switchEstate = async (req, res) => {
  try {
    const { estateId } = req.body;
    if (!estateId) {
      return res.status(400).json({ success: false, message: 'estateId is required' });
    }

    const user = await User.findById(req.user._id);

    // Check managedEstates array OR direct managerId ownership (legacy accounts)
    const inArray = user.managedEstates.some(id => id.toString() === estateId);
    const ownsEstate = !inArray && await Estate.findOne({ _id: estateId, managerId: user._id });
    if (!inArray && !ownsEstate) {
      return res.status(403).json({ success: false, message: 'You do not manage that estate' });
    }
    // Backfill if missing
    if (!inArray) {
      await User.findByIdAndUpdate(user._id, { $addToSet: { managedEstates: estateId } });
    }

    user.estateId = estateId;
    await user.save();

    const estate = await Estate.findById(estateId).select('name estateCode logoUrl settings');
    const accessToken = generateAccessToken(user._id, user.role, estateId, user.sessionId);

    return res.json({ success: true, data: { accessToken, estate } });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

// ──────────────────────────────────────────────────────────────────────────
// Password management
// ──────────────────────────────────────────────────────────────────────────

const genTempPassword = () => {
  // 10-char readable temp (avoid 0/O/1/l confusion). bcrypt hashes it; the
  // plaintext only leaves the server via email.
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(10);
  let out = '';
  for (let i = 0; i < 10; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
};

// POST /api/auth/change-password  (authenticated)
// Body: { currentPassword, newPassword }
// Residents + staff change their own password. Must know current unless
// mustChangePassword flag is set (first-login flow).
exports.changePassword = async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (!newPassword || newPassword.length < 6) {
      return res.status(400).json({ success: false, message: 'New password must be at least 6 characters' });
    }

    const user = await User.findById(req.user._id);
    if (!user) return res.status(404).json({ success: false, message: 'User not found' });

    // Skip the current-password check only when the account is on a forced
    // reset (admin issued a temp password). Everything else must verify.
    if (!user.mustChangePassword) {
      if (!currentPassword) {
        return res.status(400).json({ success: false, message: 'Current password required' });
      }
      const ok = await user.comparePassword(currentPassword);
      if (!ok) return res.status(401).json({ success: false, message: 'Current password is incorrect' });
    }

    user.passwordHash = await bcrypt.hash(newPassword, 12);
    user.mustChangePassword = false;
    // Invalidate any outstanding refresh tokens — force relogin on other devices
    user.refreshToken = null;
    user.refreshTokens = [];
    user.sessionId = null;
    await user.save();
    res.clearCookie('refreshToken');

    return res.json({ success: true, message: 'Password changed. Please sign in again.' });
  } catch (err) {
    console.error('[changePassword]', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

// POST /api/auth/forgot-password/request  (public)
// Body: { email }
// Creates a pending request for the estate manager of that user's estate to
// review. Always 200 so attackers can't enumerate emails.
exports.requestPasswordReset = async (req, res) => {
  try {
    const { email } = req.body || {};
    const okResponse = { success: true, message: 'If an account exists for that email, your estate manager has been notified.' };
    if (!email || !email.includes('@')) return res.json(okResponse);

    const user = await User.findOne({ email: email.toLowerCase().trim() })
      .populate('unitId', 'unitNumber block')
      .populate('estateId', 'name');
    if (!user || !user.isActive || !user.estateId) return res.json(okResponse);

    // Reject estate managers from the resident/security path — they go through
    // super admin instead.
    if (user.role === 'estate_manager' || user.role === 'super_admin') {
      return res.json(okResponse);
    }

    // Dedup: if an active pending request already exists for this user in the
    // last hour, don't create another — just surface the existing one.
    const since = new Date(Date.now() - 60 * 60 * 1000);
    const existing = await PasswordResetRequest.findOne({
      userId: user._id, status: 'pending', requestedAt: { $gte: since },
    });
    if (existing) return res.json(okResponse);

    const unitLabel = user.unitId
      ? `${user.unitId.block ? `Block ${user.unitId.block} · ` : ''}Unit ${user.unitId.unitNumber}`
      : '';

    const request = await PasswordResetRequest.create({
      userId:         user._id,
      estateId:       user.estateId._id,
      requesterName:  user.name,
      requesterEmail: user.email,
      requesterRole:  user.role,
      requesterUnit:  unitLabel,
      requesterPhone: user.phone || '',
      requesterIp:    (req.headers['x-forwarded-for'] || req.ip || '').toString().split(',')[0].trim(),
      userAgent:      String(req.headers['user-agent'] || '').slice(0, 400),
    });
    require('../services/socketService').emitPlatform('password_reset', user.estateId._id, { name: user.name, role: user.role });

    // Notify every estate manager of that estate via socket + email.
    try {
      const managers = await User.find({
        estateId: user.estateId._id,
        role: 'estate_manager',
        isActive: true,
      }).select('_id name email');

      const estateName = user.estateId?.name || 'your estate';
      for (const m of managers) {
        emitNotification(user.estateId._id, {
          id:    `pw-reset:${request._id}`,
          type:  'password_reset_request',
          title: '🔐 Password reset request',
          body:  `${user.name}${unitLabel ? ` · ${unitLabel}` : ''} is asking to reset their password.`,
          meta: {
            kind: 'password_reset_request',
            requestId: request._id.toString(),
            userId:    user._id.toString(),
            requesterName: user.name,
            requesterRole: user.role,
            requesterUnit: unitLabel,
          },
        }, m._id);
      }

      // Fire-and-forget email to each manager
      const FRONTEND_URL = process.env.ESTATE_MANAGER_URL || process.env.FRONTEND_URL || 'https://manager.area-connector.com';
      const reviewUrl = `${FRONTEND_URL}/settings/password-requests`;
      Promise.allSettled(managers.map(m =>
        emailService.sendPasswordResetRequestEmail?.({
          to: m.email,
          managerName: m.name,
          estateName,
          requesterName: user.name,
          requesterRole: user.role,
          requesterUnit: unitLabel,
          requesterEmail: user.email,
          reviewUrl,
        }).catch(e => console.error('[reset-request email]', m.email, e.message))
      )).catch(() => {});
    } catch (e) {
      console.error('[requestPasswordReset notify]', e.message);
    }

    return res.json(okResponse);
  } catch (err) {
    console.error('[requestPasswordReset]', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

// GET /api/auth/password-resets  (estate_manager)
exports.listPasswordResets = async (req, res) => {
  try {
    const status = req.query.status || 'pending';
    const q = { estateId: req.estateId };
    if (status !== 'all') q.status = status;
    const items = await PasswordResetRequest.find(q)
      .sort({ requestedAt: -1 })
      .limit(100)
      .populate('userId', 'name email phone role')
      .populate('reviewedBy', 'name')
      .lean();
    return res.json({ success: true, data: items });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

// POST /api/auth/password-resets/:id/approve  (estate_manager)
// Generates a temp password, emails the resident, flips mustChangePassword.
exports.approvePasswordReset = async (req, res) => {
  try {
    const request = await PasswordResetRequest.findOne({
      _id: req.params.id, estateId: req.estateId, status: 'pending',
    });
    if (!request) return res.status(404).json({ success: false, message: 'Request not found or already handled' });

    const user = await User.findById(request.userId).populate('estateId', 'name');
    if (!user) return res.status(404).json({ success: false, message: 'User no longer exists' });

    const tempPassword = genTempPassword();
    user.passwordHash = await bcrypt.hash(tempPassword, 12);
    user.mustChangePassword = true;
    user.refreshToken = null;
    user.refreshTokens = [];
    user.sessionId = null;
    await user.save();

    request.status = 'approved';
    request.reviewedBy = req.user._id;
    request.reviewedAt = new Date();
    await request.save();

    // Email the resident with the temp password.
    try {
      const loginUrl = user.role === 'security'
        ? (process.env.SECURITY_URL || 'https://areaguards.area-connector.com')
        : (process.env.RESIDENT_URL || 'https://areamates.area-connector.com');
      await emailService.sendInviteEmail({
        to: user.email,
        name: user.name,
        estateName: user.estateId?.name || 'your estate',
        loginUrl,
        tempPassword,
      });
    } catch (e) {
      console.error('[approve reset email]', e.message);
    }

    // Push a notification to the user so they know on the device too.
    try {
      emitNotification(request.estateId, {
        id: `pw-reset-approved:${request._id}`,
        type: 'password_reset_approved',
        title: '🔐 Password reset approved',
        body:  'Your estate manager approved your reset. Check your email for the temporary password.',
        meta:  { kind: 'password_reset_approved' },
      }, user._id);
    } catch {}

    return res.json({ success: true, data: request });
  } catch (err) {
    console.error('[approvePasswordReset]', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

// POST /api/auth/password-resets/:id/deny  (estate_manager)
exports.denyPasswordReset = async (req, res) => {
  try {
    const { reason } = req.body || {};
    const request = await PasswordResetRequest.findOne({
      _id: req.params.id, estateId: req.estateId, status: 'pending',
    });
    if (!request) return res.status(404).json({ success: false, message: 'Request not found or already handled' });

    request.status = 'denied';
    request.reviewedBy = req.user._id;
    request.reviewedAt = new Date();
    request.denyReason = (reason || '').slice(0, 300);
    await request.save();

    try {
      emitNotification(request.estateId, {
        id: `pw-reset-denied:${request._id}`,
        type: 'password_reset_denied',
        title: '🔐 Password reset was declined',
        body:  'Your estate manager declined your reset request. Contact them directly to resolve.',
        meta:  { kind: 'password_reset_denied' },
      }, request.userId);
    } catch {}

    return res.json({ success: true, data: request });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

// GET /api/auth/password-resets/pending-all  (super_admin)
// Lists pending reset requests across every estate for the ops dashboard.
exports.listAllPendingResets = async (req, res) => {
  try {
    const items = await PasswordResetRequest.find({ status: 'pending' })
      .sort({ requestedAt: -1 })
      .limit(100)
      .populate('userId', 'name email phone role')
      .populate('estateId', 'name estateCode')
      .lean();
    return res.json({ success: true, data: items });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

// POST /api/auth/password-resets/:id/approve-admin — super admin approve
// across estates. Mirrors approvePasswordReset but doesn't scope by estateId.
exports.adminApprovePasswordReset = async (req, res) => {
  try {
    const request = await PasswordResetRequest.findOne({ _id: req.params.id, status: 'pending' });
    if (!request) return res.status(404).json({ success: false, message: 'Request not found or already handled' });

    const user = await User.findById(request.userId).populate('estateId', 'name');
    if (!user) return res.status(404).json({ success: false, message: 'User no longer exists' });

    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
    const bytes = crypto.randomBytes(10);
    let tempPassword = '';
    for (let i = 0; i < 10; i++) tempPassword += alphabet[bytes[i] % alphabet.length];

    user.passwordHash = await bcrypt.hash(tempPassword, 12);
    user.mustChangePassword = true;
    user.refreshToken = null;
    user.refreshTokens = [];
    user.sessionId = null;
    await user.save();

    request.status = 'approved';
    request.reviewedBy = req.user._id;
    request.reviewedAt = new Date();
    await request.save();

    try {
      const loginUrl = user.role === 'security'
        ? (process.env.SECURITY_URL || 'https://areaguards.area-connector.com')
        : (process.env.RESIDENT_URL || 'https://areamates.area-connector.com');
      await emailService.sendInviteEmail({
        to: user.email,
        name: user.name,
        estateName: user.estateId?.name || 'your estate',
        loginUrl,
        tempPassword,
      });
    } catch (e) {
      console.error('[adminApprovePasswordReset email]', e.message);
    }

    return res.json({ success: true, data: request });
  } catch (err) {
    console.error('[adminApprovePasswordReset]', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

// POST /api/auth/password-resets/:id/deny-admin — super admin deny
exports.adminDenyPasswordReset = async (req, res) => {
  try {
    const { reason } = req.body || {};
    const request = await PasswordResetRequest.findOne({ _id: req.params.id, status: 'pending' });
    if (!request) return res.status(404).json({ success: false, message: 'Request not found or already handled' });
    request.status = 'denied';
    request.reviewedBy = req.user._id;
    request.reviewedAt = new Date();
    request.denyReason = (reason || '').slice(0, 300);
    await request.save();
    return res.json({ success: true, data: request });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};
