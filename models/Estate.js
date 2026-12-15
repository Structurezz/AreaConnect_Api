const mongoose = require('mongoose');

const estateSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  address: { type: String, required: true },
  logoUrl: { type: String, default: '' },
  estateCode: {
    type: String,
    unique: true,
    uppercase: true,
    trim: true,
  },
  managerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  settings: {
    requireVisitorApproval: { type: Boolean, default: false },
    marketplaceApproval: { type: Boolean, default: false },
    allowGuestChat: { type: Boolean, default: true },
    // Family members added by residents wait for a manager to approve them
    // before their invite goes out (otherwise invites are sent straight away).
    householdApproval: { type: Boolean, default: false },
    // Restricting services for unpaid dues — off until the manager confirms the
    // estate constitution allows it (utils/duesEnforcement).
    duesEnforcement: {
      enabled:            { type: Boolean, default: false },
      // What gives the estate the right to do this — not only the constitution.
      // constitutionClause holds the reference text for whichever basis is picked.
      basisType:          { type: String, enum: ['constitution', 'agm_resolution', 'agreement', 'estate_rules', 'other'], default: 'constitution' },
      constitutionClause: { type: String, default: '' },
      noticeDays:         { type: Number, default: 14, min: 7, max: 60 },
      minOverdueDays:     { type: Number, default: 30, min: 0, max: 365 },
      minAmount:          { type: Number, default: 0, min: 0 },
      services:           { type: [String], default: ['visitor_passes', 'community', 'events', 'marketplace'] },
      confirmedAt:        { type: Date, default: null },
      confirmedBy:        { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    },
  },
  location: {
    lat: { type: Number, default: null },
    lng: { type: Number, default: null },
    formattedAddress: { type: String, default: '' },
    placeId: { type: String, default: '' },
    geocodedAt: Date,
  },
  constitution: {
    fileUrl: { type: String, default: '' },
    fileName: { type: String, default: '' },
    sizeBytes: { type: Number, default: 0 },
    uploadedAt: Date,
    uploadedById: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    extractedText: { type: String, default: '' }, // used to ground AI judge/lawyers
    pageCount: { type: Number, default: 0 },
  },
  // Profile captured during admin onboarding
  city:         { type: String, default: '', trim: true },
  state:        { type: String, default: '', trim: true },
  estateType:   { type: String, default: '' }, // gated, residential, mixed, commercial, cooperative
  unitCount:    { type: Number, default: 0 },
  contactPhone: { type: String, default: '' },
  contactEmail: { type: String, default: '' },
  adminNotes:   { type: String, default: '' },
  onboarding: {
    source:  { type: String, enum: ['self', 'wizard', 'bulk', 'invite', 'portfolio', 'legacy'], default: 'self' },
    byId:    { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    batchId: { type: String, default: '' },
  },
  // Site type (utils/siteTypes): estate, school, university, hotel, industrial, hospital.
  // Drives the wording in the apps, which modules start on (modules holds the
  // manager's overrides), pass categories, visiting hours and the induction
  // text contractors accept at the gate.
  site: {
    type:          { type: String, enum: ['estate', 'school', 'university', 'hotel', 'industrial', 'hospital'], default: 'estate' },
    modules:       { type: mongoose.Schema.Types.Mixed, default: {} },
    inductionText: { type: String, default: '' },
    // How big the site is, in what it's priced by (utils/sectorPricing):
    // students, rooms, beds, staff or homes. Declared by the manager.
    size:          { type: Number, default: 0 },
    visitingHours: {
      start:         { type: String, default: '10:00' }, // HH:MM, site local time
      end:           { type: String, default: '20:00' },
      maxPerPatient: { type: Number, default: 0 },       // 0 = no limit
    },
  },
  isActive: { type: Boolean, default: true },
  // The AreaConnector demo site (scripts/setupDemoSite.js, utils/demoSite):
  // used to record social Reels. Never emails / SMSes anyone, and is left out
  // of platform stats and estate lists unless asked for.
  isDemo: { type: Boolean, default: false, index: true },
}, { timestamps: true });

// Generate a unique 6-char estate invite code before saving
estateSchema.pre('save', function (next) {
  if (!this.estateCode) {
    // Unambiguous characters, crypto-random (was Math.random)
    const ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    this.estateCode = Array.from({ length: 8 }, () => ABC[require('crypto').randomInt(ABC.length)]).join('');
  }
  next();
});

module.exports = mongoose.model('Estate', estateSchema);
