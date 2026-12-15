// Creates (or repairs) the AreaConnector demo site that the social journey
// Reels are recorded on (services/social/journeys.js): one estate flagged
// isDemo, a few blocks and units, a gate, a free Premium comp so every
// feature is on, and three accounts on our own domain:
//
//   demo.manager@demo.area-connector.com   estate manager
//   demo.guard@demo.area-connector.com     security (guard app)
//   demo.resident@demo.area-connector.com  resident (AreaMates), unit A3
//
// No phone numbers anywhere, so nothing is ever texted. Emails to
// @demo.area-connector.com are dropped by the email service, and visitor
// passes on a demo estate never email / SMS the visitor (utils/demoSite).
// Records are written straight to the database, so no welcome, comp-gift or
// signup emails go out. The resident gets one open invoice (service charge)
// and one paid bill with a receipt, for the dues journey.
//
// Passwords are strong random ones, kept in AppConfig 'social.demoAccounts'
// (the recorder signs in with them). Existing passwords are kept when they
// still work. The old @estate-demo.com seed accounts are never touched.
//
//   node scripts/setupDemoSite.js            dry run: prints what it would do
//   node scripts/setupDemoSite.js --apply    writes
//   MONGODB_URI=mongodb://127.0.0.1:27027/ac node scripts/setupDemoSite.js --apply
//   --show-passwords                         print the passwords too

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const crypto = require('crypto');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const Estate = require('../models/Estate');
const User = require('../models/User');
const Unit = require('../models/Unit');
const SitePlace = require('../models/SitePlace');
const Plan = require('../models/Plan');
const Subscription = require('../models/Subscription');
const PaymentSchedule = require('../models/PaymentSchedule');
const Payment = require('../models/Payment');
const AppConfig = require('../models/AppConfig');
const { DEMO_DOMAIN, CONFIG_KEY } = require('../utils/demoSite');

const APPLY = process.argv.includes('--apply');
const SHOW = process.argv.includes('--show-passwords');
const NAME = 'AreaConnector Demo Estate';
const ADDRESS = 'Admiralty Way, Lekki Phase 1, Lagos';
const LOC = { lat: 6.4474, lng: 3.4723 };
const UNITS = [
  ['A', 'A1', 'apartment'], ['A', 'A2', 'apartment'], ['A', 'A3', 'apartment'], ['A', 'A4', 'apartment'],
  ['B', 'B1', 'house'], ['B', 'B2', 'house'], ['B', 'B3', 'house'], ['B', 'B4', 'house'],
];
const RESIDENT_UNIT = 'A3';
const ACCOUNTS = {
  manager:  { email: `demo.manager@${DEMO_DOMAIN}`,  name: 'Adaeze Okafor', role: 'estate_manager' },
  guard:    { email: `demo.guard@${DEMO_DOMAIN}`,    name: 'Musa Ibrahim',  role: 'security' },
  resident: { email: `demo.resident@${DEMO_DOMAIN}`, name: 'Tolu Adeyemi',  role: 'resident' },
};
const BILLS = {
  open: { title: 'Service charge · Q1 2027', type: 'maintenance', amount: 150000 },
  paid: { title: 'Security levy · December', type: 'security_dues', amount: 25000 },
};

const log = [];
const act = (msg) => { log.push(msg); console.log(`${APPLY ? '✔' : '•'} ${msg}`); };
const strongPassword = () => `${crypto.randomBytes(18).toString('base64url')}!a9`;
const fakeId = () => new mongoose.Types.ObjectId();

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is not set');
  const host = uri.replace(/\/\/[^@]*@/, '//***@').replace(/\?.*$/, '');
  console.log(`${APPLY ? 'APPLYING' : 'DRY RUN (use --apply to write)'} → ${host}\n`);
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 15000 });

  const saved = (await AppConfig.findOne({ key: CONFIG_KEY }).lean())?.value || {};
  const premium = await Plan.findOne({ slug: { $in: ['ultimate', 'premium'] } }).lean() || await Plan.findOne({ name: /premium/i }).lean();
  if (!premium) console.warn('! No premium plan found (run utils/seedPlans.js first) — the comp needs one');

  // ── Estate ────────────────────────────────────────────────────────
  let estate = await Estate.findOne({ isDemo: true, name: NAME }) || await Estate.findOne({ name: NAME });
  const estateFields = {
    name: NAME, address: ADDRESS, city: 'Lagos', state: 'Lagos', estateType: 'gated', unitCount: UNITS.length,
    contactEmail: ACCOUNTS.manager.email, contactPhone: '', isActive: true, isDemo: true,
    'site.type': 'estate', 'location.lat': LOC.lat, 'location.lng': LOC.lng, 'location.formattedAddress': ADDRESS,
    'settings.requireVisitorApproval': false, 'settings.duesEnforcement.enabled': false,
    adminNotes: 'Demo site for social Reels (scripts/setupDemoSite.js). Not a customer.',
  };
  if (!estate) {
    act(`create estate "${NAME}" (site type estate, isDemo)`);
    if (APPLY) estate = await Estate.create({ name: NAME, address: ADDRESS, isDemo: true, site: { type: 'estate' }, onboarding: { source: 'wizard' } });
    else estate = { _id: fakeId(), isNew: true };
  } else {
    act(`estate exists (${estate._id}${estate.isDemo ? ', isDemo' : ', will flag isDemo'}) — repair fields`);
  }
  if (APPLY) await Estate.updateOne({ _id: estate._id }, { $set: estateFields });
  const estateId = estate._id;

  // ── Units ─────────────────────────────────────────────────────────
  const unitIds = {};
  for (const [block, unitNumber, type] of UNITS) {
    let u = estate.isNew ? null : await Unit.findOne({ estateId, unitNumber });
    if (!u) {
      act(`create unit ${unitNumber} (Block ${block})`);
      if (APPLY) u = await Unit.create({ estateId, unitNumber, block, type, status: 'vacant' });
      else u = { _id: fakeId() };
    } else if (u.block !== block) {
      act(`unit ${unitNumber}: block "${u.block}" → "${block}"`);
      if (APPLY) await Unit.updateOne({ _id: u._id }, { $set: { block } });
    }
    unitIds[unitNumber] = u._id;
  }

  // ── Gate ──────────────────────────────────────────────────────────
  if (!(estate.isNew ? null : await SitePlace.findOne({ estateId, kind: 'gate' }))) {
    act('create gate "Main gate" (Google Maps pin)');
    if (APPLY) await SitePlace.create({ estateId, name: 'Main gate', kind: 'gate', lat: LOC.lat, lng: LOC.lng, address: ADDRESS, description: 'Admiralty Way entrance' });
  }

  // ── Accounts ──────────────────────────────────────────────────────
  const creds = {};
  for (const [key, a] of Object.entries(ACCOUNTS)) {
    let user = await User.findOne({ email: a.email }).select('+passwordHash');
    if (user && String(user.estateId) !== String(estateId) && !estate.isNew) console.warn(`! ${a.email} belongs to another estate — it will be moved to the demo estate`);
    let password = saved.accounts?.[key]?.password;
    const works = user && password && user.passwordHash && await bcrypt.compare(password, user.passwordHash).catch(() => false);
    if (!works) password = strongPassword();
    const fields = {
      name: a.name, role: a.role, estateId, isActive: true, mustChangePassword: false, phone: '',
      ...(key === 'manager' ? { managedEstates: [estateId], teamRole: 'owner' } : {}),
      ...(key === 'guard' ? { guardPost: 'gate' } : {}),
      ...(key === 'resident' ? { unitId: unitIds[RESIDENT_UNIT], householdRole: 'primary', householdStatus: 'active' } : {}),
    };
    if (!user) {
      act(`create ${key} ${a.email} (${a.name}, ${a.role}, no phone)`);
      if (APPLY) user = await User.create({ email: a.email, passwordHash: await bcrypt.hash(password, 12), ...fields });
      else user = { _id: fakeId() };
    } else {
      act(`${key} ${a.email} exists — repair${works ? '' : ' + new password'}`);
      if (APPLY) await User.updateOne({ _id: user._id }, { $set: { ...fields, ...(works ? {} : { passwordHash: await bcrypt.hash(password, 12) }) }, $unset: { refreshToken: 1 } });
    }
    creds[key] = { email: a.email, password, userId: String(user._id), name: a.name };
  }
  const resident = creds.resident;
  if (APPLY) {
    await Unit.updateOne({ _id: unitIds[RESIDENT_UNIT] }, { $set: { status: 'occupied' }, $addToSet: { residentIds: new mongoose.Types.ObjectId(resident.userId) } });
    await Estate.updateOne({ _id: estateId }, { $set: { managerId: new mongoose.Types.ObjectId(creds.manager.userId) } });
  }

  // ── Subscription: Premium comp, no expiry ─────────────────────────
  const sub = estate.isNew ? null : await Subscription.findOne({ estateId }).lean();
  const compOk = sub?.status === 'active' && sub?.comp?.isActive && (!sub.comp.expiresAt || sub.comp.expiresAt > new Date());
  if (!compOk) act(`${sub ? 'repair' : 'create'} subscription: active, ${premium?.name || 'Premium'} comp, never expires`);
  if (APPLY && premium) {
    await Subscription.updateOne({ estateId }, {
      $set: {
        planId: premium._id, status: 'active', cycle: 'monthly', billingModel: 'flat', nextBillingDate: new Date('2099-01-01'),
        notes: 'AreaConnector demo site (social Reels)',
        comp: { isActive: true, planId: premium._id, reason: 'AreaConnector demo site (social Reels)', expiresAt: null, grantedAt: sub?.comp?.grantedAt || new Date() },
      },
      $setOnInsert: { estateId, startDate: new Date() },
    }, { upsert: true });
  }

  // ── Bills: one open invoice, one paid with a receipt ──────────────
  const due = new Date(Date.now() + 45 * 864e5);
  for (const [k, b] of Object.entries(BILLS)) {
    let sch = estate.isNew ? null : await PaymentSchedule.findOne({ estateId, title: b.title });
    if (!sch) {
      act(`create payment schedule "${b.title}" (₦${b.amount.toLocaleString()})`);
      if (APPLY) sch = await PaymentSchedule.create({ estateId, createdBy: creds.manager.userId, title: b.title, type: b.type, amount: b.amount, dueDate: k === 'open' ? due : new Date(Date.now() - 10 * 864e5), frequency: 'one_time', targetAll: true });
    } else if (k === 'open' && APPLY) {
      await PaymentSchedule.updateOne({ _id: sch._id }, { $set: { dueDate: due } }); // keep it "Due", not overdue
    }
    if (!sch) continue;
    const pay = await Payment.findOne({ scheduleId: sch._id, residentId: resident.userId });
    const want = k === 'open'
      ? { status: 'pending' }
      : { status: 'paid', method: 'bank_transfer', paidAt: pay?.paidAt || new Date(Date.now() - 6 * 864e5), notes: 'Paid by bank transfer' };
    if (!pay) {
      act(`create ${k === 'open' ? 'open invoice' : 'paid bill + receipt'} for the resident: ${b.title}`);
      if (APPLY) await Payment.create({ scheduleId: sch._id, residentId: resident.userId, estateId, amount: b.amount, ...want, recordedBy: k === 'paid' ? creds.manager.userId : undefined });
    } else if (pay.status !== want.status) {
      act(`reset ${b.title} to ${want.status}`);
      if (APPLY) await Payment.updateOne({ _id: pay._id }, k === 'open' ? { $set: { status: 'pending' }, $unset: { method: 1, paidAt: 1, paystackReference: 1 } } : { $set: want });
    }
  }

  // ── Saved accounts for the recorder ───────────────────────────────
  const value = { estateId: String(estateId), estateName: NAME, accounts: creds, updatedAt: new Date() };
  act(`save accounts to AppConfig "${CONFIG_KEY}"`);
  if (APPLY) await AppConfig.updateOne({ key: CONFIG_KEY }, { $set: { value } }, { upsert: true });

  console.log(`\n${APPLY ? 'Done' : 'Dry run'}: ${log.length} step(s). Estate ${estateId}.`);
  for (const [k, c] of Object.entries(creds)) console.log(`  ${k.padEnd(8)} ${c.email}${SHOW ? `  ${c.password}` : ''}`);
  if (!SHOW) console.log('  (passwords in AppConfig; --show-passwords prints them)');
}

main().then(() => mongoose.disconnect()).catch(async (err) => { console.error(`❌ ${err.message}`); await mongoose.disconnect().catch(() => {}); process.exit(1); });
