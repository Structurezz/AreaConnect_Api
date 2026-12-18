const mongoose = require('mongoose');

const prospectSchema = new mongoose.Schema({
  name:    { type: String, required: true },
  title:   { type: String, default: '' },
  company: { type: String, required: true },
  email:   { type: String, required: true },
  phone:   { type: String, default: '' },
  city:    { type: String, default: '' },
  state:   { type: String, default: '' },
  type: {
    type: String,
    enum: ['developer', 'estate_manager', 'property_company', 'investment_firm', 'government', 'residents_assoc', 'security_company', 'school', 'university', 'hotel', 'hospital', 'industrial'],
    default: 'estate_manager',
  },
  status: {
    type: String,
    enum: ['new', 'contacted', 'interested', 'converted', 'declined'],
    default: 'new',
  },
  // Which kind of site they run (estate, school, university, hotel, hospital, industrial)
  sector:      { type: String, default: 'estate', index: true },
  website:     { type: String, default: '' },
  emailSentAt: { type: Date },
  followedUpAt: { type: Date },   // the AI sales agent's follow-up email (services/team)
  directLookupAt: { type: Date }, // Tunde looked for the person's own address (the one on file is a shared inbox)
  // Can we actually reach them? ok | no_domain (no mail server) | bounced |
  // undeliverable (stuck "delayed" at Resend) | sample (seeded demo data).
  // Anything but ok/unchecked is never emailed by the AI team.
  emailStatus:    { type: String, enum: ['ok', 'no_domain', 'bounced', 'undeliverable', 'sample'], default: undefined },
  emailCheckedAt: { type: Date },
  notes:       { type: String, default: '' },
}, { timestamps: true });

module.exports = mongoose.model('Prospect', prospectSchema);
