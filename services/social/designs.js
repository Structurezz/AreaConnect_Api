// How each post looks: the ad-studio spec (landing src/ads/SocialPost.jsx)
// for every feature, journey and solution in content.js. `phone` picks a
// real landing mockup: ['feature', visitors|safety|calls|payments|
// marketplace|community|admin|guard|sectors], ['sector', estate|university|
// school|hotel|industrial|hospital], ['guard','guard'], ['desktop','admin'],
// or ['extra', court-file|court-jury|court-verdict|lawyer|nkechi-hello|
// nkechi-rules|fm|buzz|household|polls].
//
// Copy is short on purpose (the caption carries the detail): two-line
// headline, one-sentence sub, three points of under ~30 characters.

const FEATURE = {
  'visitor-pass':     { phone: ['feature', 'visitors'], accent: '#6366f1', tag: 'AreaMates', head: ['Guests at the gate', 'in seconds.'], sub: 'Send a visitor pass from your phone. Security checks them in with one tap.', points: ['QR code + 6-digit code', 'Shared on WhatsApp', 'Directions to the gate'] },
  'guard-verify':     { phone: ['guard', 'guard'], accent: '#0ea5e9', tag: 'AreaGuards', head: ['Scan. Verify.', 'Open the gate.'], sub: 'Guards verify every visitor by QR or code and check them in with one tap.', points: ['Scan QR or type the code', 'One-tap check-in & out', 'Every entry logged'] },
  'pay-dues':         { phone: ['feature', 'payments'], accent: '#10b981', tag: 'Payments', head: ['Service charge,', 'paid from your phone.'], sub: 'Card, transfer or USSD through Paystack, with invoices and receipts.', points: ['Card, transfer or USSD', 'Invoices & receipts', 'Managers see who paid'] },
  sos:                { phone: ['feature', 'safety'], accent: '#ef4444', tag: 'AreaMates', head: ['Help is', 'one press away.'], sub: 'SOS goes straight to security and management, with where you are.', points: ['Security, fire or medical', 'Siren on the guard app', 'Managers follow it live'] },
  'personal-safety':  { phone: ['feature', 'safety'], accent: '#ef4444', tag: 'Personal safety', head: ['Feeling unsafe?', 'Tell security quietly.'], sub: 'A silent alarm, your live location, and the gate watching for you.', points: ['Silent “I’m being followed”', 'Live location to security', 'Gate watch on your way home'] },
  blacklist:          { phone: ['guard', 'guard'], accent: '#0f172a', tag: 'AreaGuards', head: ['Not welcome?', 'The gate already knows.'], sub: 'Blacklist a visitor once. Every guard sees “access denied”.', points: ['One central blacklist', '“Access denied” at every gate', 'Every attempt logged'] },
  'offline-guard':    { phone: ['feature', 'guard'], accent: '#0ea5e9', tag: 'AreaGuards', head: ['Network down?', 'The gate keeps working.'], sub: 'Check-ins are saved on the phone and sync when the network is back.', points: ['Works with no internet', 'Saved on the device', 'Syncs automatically'] },
  announcements:      { phone: ['feature', 'admin'], accent: '#10b981', tag: 'Manager', head: ['Know who read', 'your notice.'], sub: 'Announcements to everyone at once, with read receipts.', points: ['One notice, every member', 'Push to every phone', 'Read receipts'] },
  households:         { phone: ['extra', 'household'], accent: '#10b981', tag: 'Household', head: ['One account,', 'the whole family.'], sub: 'Add family members and choose what each person can use.', points: ['Family never pays extra', 'Choose what each person sees', 'Everyone has a login'] },
  marketplace:        { phone: ['feature', 'marketplace'], accent: '#f59e0b', tag: 'Marketplace', head: ['Buy from your', 'neighbours.'], sub: 'A marketplace on your site, with payment held safely in escrow.', points: ['Buy & sell on site', 'Escrow keeps money safe', 'Real, verified members'] },
  lounge:             { phone: ['feature', 'community'], accent: '#ec4899', tag: 'Community', head: ['Your community,', 'in one place.'], sub: 'Posts, stories, polls and events. No more lost WhatsApp messages.', points: ['Community lounge', 'Polls & events', 'Chat and in-app calls'] },
  'roll-call':        { phone: ['sector', 'industrial'], accent: '#f97316', tag: 'Roll-call', head: ['Emergency?', 'Know who is safe.'], sub: 'Everyone answers “I’m safe” or “I need help” from their phone.', points: ['One-tap roll-call', '“I’m safe” or “I need help”', 'See who hasn’t answered'] },
  requests:           { phone: ['sector', 'hotel'], accent: '#8b5cf6', tag: 'Requests', head: ['Report it once.', 'Track it till it’s fixed.'], sub: 'Repairs, housekeeping and room service go straight to the right staff.', points: ['Routed to the right team', 'Track it from your phone', 'No more “who did you tell?”'] },
  wallet:             { phone: ['desktop', 'admin'], accent: '#10b981', tag: 'Manager', layout: 'center', head: ['Collected online,', 'withdrawn to your bank.'], sub: 'Every payment in one wallet. Withdraw straight to your bank account.', points: ['One wallet for every payment', 'Withdraw to your bank', 'A clear record'] },
  nkechi:             { phone: ['extra', 'nkechi-hello'], accent: '#ec4899', tag: 'Nkechi AI', head: ['Meet Nkechi,', 'your AI neighbour.'], sub: 'She lives in your group chat and answers questions any time.', points: ['Answers instantly', 'Knows your site', 'Plain English, any time'] },
  deliveries:         { phone: ['feature', 'guard'], accent: '#f59e0b', tag: 'AreaGuards', head: ['Every delivery,', 'every vehicle, logged.'], sub: 'Riders, suppliers and vehicles recorded at the gate, with times.', points: ['Delivery passes for riders', 'Vehicle log in and out', 'Supplier & contractor passes'] },
  'dues-enforcement': { phone: ['feature', 'payments'], accent: '#10b981', tag: 'Estates', head: ['Fair on everyone', 'who already paid.'], sub: 'A notice, a grace period, then a pause that lifts as soon as they pay.', points: ['Automatic notice first', 'A grace period to pay', 'Lifted the moment they pay'] },
  analytics:          { phone: ['desktop', 'admin'], accent: '#10b981', tag: 'Manager', layout: 'center', head: ['See everything.', 'One dashboard.'], sub: 'Members, visitors, payments and alerts, live.', points: ['Visitor traffic', 'Who has paid', 'Alerts handled'] },
  calls:              { phone: ['feature', 'calls'], accent: '#6366f1', tag: 'AreaMates', head: ['Call the gate.', 'No number needed.'], sub: 'Talk to security straight from the app, privately.', points: ['Free in-app calls', 'No numbers swapped', 'Private and secure'] },
  'estate-court':     { phone: ['extra', 'court-file'], accent: '#6366f1', tag: 'Estate court', head: ['Neighbour dispute?', 'Take it to court.'], sub: 'File a case in the app and settle it fairly, out in the open.', points: ['File a case in minutes', 'Both sides are heard', 'Track every stage live'] },
  'court-jury':       { phone: ['extra', 'court-jury'], accent: '#7c3aed', tag: 'Estate court', head: ['Your neighbours', 'are the jury.'], sub: 'Neighbours chosen at random hear both sides, then vote.', points: ['Random neighbour jury', 'Private, fair voting', 'Results update live'] },
  'ai-lawyer':        { phone: ['extra', 'lawyer'], accent: '#dc2626', tag: 'Estate court', head: ['Your own', 'AI lawyer.'], sub: 'Private advice from AI counsel who knows your estate’s rules.', points: ['Private consultation', 'Knows your constitution', 'Suggests a settlement first'] },
  'ask-nkechi':       { phone: ['extra', 'nkechi-rules'], accent: '#f97316', tag: 'Nkechi AI', head: ['What are the rules?', 'Ask Nkechi.'], sub: 'Nkechi explains your site’s constitution in plain words.', points: ['Parking, pets, noise & more', 'From your constitution', 'Available any time'] },
  'estate-fm':        { phone: ['extra', 'fm'], accent: '#a855f7', tag: 'AreaConnector FM', head: ['Your site has', 'its own radio.'], sub: 'Live shows, mixtapes and podcasts from your own community.', points: ['Live DJ shows', 'Community podcasts', 'Tune in from anywhere'] },
  buzz:               { phone: ['extra', 'buzz'], accent: '#ec4899', tag: 'Neighbours', head: ['Check on a neighbour', 'with one tap.'], sub: 'Send a gentle buzz to someone on your site, no call needed.', points: ['Check in, say hello', 'Free calls to neighbours', 'Great for elderly neighbours'] },
  polls:              { phone: ['extra', 'polls'], accent: '#8b5cf6', tag: 'Polls', head: ['Big decision?', 'Let everyone vote.'], sub: 'Run polls for everyone on your site and see results live.', points: ['One member, one vote', 'Live results', 'Close on a date you choose'] },
  'every-site':       { phone: ['feature', 'sectors'], accent: '#14b8a6', tag: 'Every site', head: ['One app.', 'Every kind of site.'], sub: 'Estates, campuses, schools, hotels, industries and hospitals.', points: ['Visitor passes everywhere', 'Gate check-in in seconds', 'Directions for guests'] },
};

const STEPS = {
  'visitor-journey': { phone: ['feature', 'visitors'], accent: '#6366f1', tag: 'How it works', head: ['From invite to gate', 'in under a minute.'], sub: 'This is how a visitor gets in with AreaConnector.', points: ['Create a pass in AreaMates', 'Share it on WhatsApp', 'Guard scans, one tap in'] },
  'payment-journey': { phone: ['feature', 'payments'], accent: '#10b981', tag: 'How it works', head: ['Collecting dues,', 'without the chasing.'], sub: 'From payment schedule to your bank account.', points: ['Set the schedule once', 'Members pay by card or USSD', 'Withdraw to your bank'] },
  'sos-journey':     { phone: ['feature', 'safety'], accent: '#ef4444', tag: 'How it works', head: ['Someone presses SOS.', 'Here’s what happens.'], sub: 'Help that’s organised, not improvised.', points: ['The right staff are alerted', 'A siren on the guard app', 'Managers follow it live'] },
  'hotel-journey':   { phone: ['sector', 'hotel'], accent: '#8b5cf6', tag: 'How it works', head: ['A guest stay,', 'check-in to check-out.'], sub: 'Access starts at check-in and ends on its own at check-out.', points: ['Check the guest in', 'Requests from the room', 'Access ends at check-out'] },
};

const SECTOR = {
  estate:     { phone: ['sector', 'estate'], accent: '#10b981', tag: 'Estates', head: ['Estate life,', 'upgraded.'], sub: 'Visitors, dues, security and neighbours in one app.', points: ['Visitor passes in seconds', 'Pay dues in the app', 'SOS & safety tools'] },
  university: { phone: ['sector', 'university'], accent: '#2563eb', tag: 'Universities', head: ['Campus life,', 'connected.'], sub: 'Hostel visits, a campus map and student requests in one app.', points: ['Hostel visiting hours', 'Campus map for visitors', 'Hostel fees in the app'] },
  school:     { phone: ['sector', 'school'], accent: '#f59e0b', tag: 'Schools', head: ['Every child home', 'with the right person.'], sub: 'Parents pay fees, get notices and send pickup passes from their phone.', points: ['Authorised pickup passes', 'School fees in the app', 'Notices reach every parent'] },
  hotel:      { phone: ['sector', 'hotel'], accent: '#8b5cf6', tag: 'Hotels', head: ['Guest requests,', 'answered fast.'], sub: 'Guests send requests and invite visitors. Your front desk sees it all.', points: ['Live room board', 'Access ends at check-out', 'Every request tracked'] },
  industrial: { phone: ['sector', 'industrial'], accent: '#f97316', tag: 'Industries', head: ['Every worker', 'accounted for.'], sub: 'Roll-calls, contractor inductions and shift logs in one place.', points: ['Contractor safety induction', 'Emergency roll-call', 'Shift and gate logs'] },
  hospital:   { phone: ['sector', 'hospital'], accent: '#f43f5e', tag: 'Hospitals', head: ['Calmer wards', 'start at the gate.'], sub: 'Patient-visit passes, visiting hours and visitor limits.', points: ['Patient-visit passes', 'Fair visitor limits', 'Call-a-nurse requests'] },
};

// Phones a tip can show beside it, by category.
const TIP_PHONE = {
  security: ['guard', 'guard'], safety: ['feature', 'safety'], management: ['feature', 'admin'],
  payments: ['feature', 'payments'], community: ['feature', 'community'],
};
// The screen that matches what a tip or fun post is about, read from its
// words (a gate-queue tip shows the visitor pass, not the safety screen);
// the category's phone when nothing matches.
const PHONE_WORDS = [
  [/\b(visitor|guest|gate ?pass|pass code|queue|dispatch|rider|deliver|delivery|direction|location pin|gps|address)/i, ['feature', 'visitors']],
  [/\b(guard|gateman|shift|blacklist|check[- ]?in|security post|gatehouse)/i, ['guard', 'guard']],
  [/\b(pay|paid|dues|service charge|levy|levies|fee|fees|invoice|receipt|naira|₦)/i, ['feature', 'payments']],
  [/\b(sos|emergency|followed|unsafe|walking home|panic|fire|flood)/i, ['feature', 'safety']],
  [/\b(notice|announce|whatsapp group|broadcast|meeting|read receipt)/i, ['feature', 'admin']],
  [/\b(neighbou?r|community|event|party|owambe|lounge)/i, ['feature', 'community']],
  [/\b(vote|poll)/i, ['extra', 'polls']],
  [/\b(repair|leak|plumber|electrician|generator|light|nepa|water)/i, ['sector', 'hotel']],
  [/\b(sell|buy|market|food|jollof)/i, ['feature', 'marketplace']],
  [/\b(call|phone the gate|ring)/i, ['feature', 'calls']],
];
function phoneFor(text = '', fallback = ['feature', 'visitors']) {
  for (const [re, phone] of PHONE_WORDS) if (re.test(text)) return phone;
  return fallback;
}

const TIP_ACCENT = { security: '#0ea5e9', safety: '#ef4444', management: '#10b981', payments: '#10b981', community: '#ec4899' };
const FUN_ACCENT = { question: '#ec4899', thisorthat: '#8b5cf6', relatable: '#f59e0b', fillblank: '#14b8a6' };

// Colour presets for the admin picker (the landing's own accents).
const SWATCHES = [
  { label: 'Emerald', value: '#10b981' }, { label: 'Indigo', value: '#6366f1' }, { label: 'Sky', value: '#0ea5e9' },
  { label: 'Blue', value: '#2563eb' }, { label: 'Violet', value: '#8b5cf6' }, { label: 'Pink', value: '#ec4899' },
  { label: 'Rose', value: '#f43f5e' }, { label: 'Red', value: '#ef4444' }, { label: 'Orange', value: '#f97316' },
  { label: 'Amber', value: '#f59e0b' }, { label: 'Teal', value: '#14b8a6' }, { label: 'Slate', value: '#0f172a' },
];

// Every phone screen the admin can pick.
const PHONES = [
  ['feature', 'visitors', 'Visitor pass'], ['feature', 'safety', 'SOS & safety'], ['feature', 'calls', 'Gate calls'],
  ['feature', 'payments', 'Payments'], ['feature', 'marketplace', 'Marketplace'], ['feature', 'community', 'Community lounge'],
  ['feature', 'admin', 'Manager app'], ['feature', 'guard', 'Guard: verify'], ['feature', 'sectors', 'Every site'],
  ['guard', 'guard', 'Guard app'], ['desktop', 'admin', 'Manager dashboard (desktop)'],
  ['sector', 'estate', 'Estate'], ['sector', 'university', 'University'], ['sector', 'school', 'School'],
  ['sector', 'hotel', 'Hotel'], ['sector', 'industrial', 'Industrial'], ['sector', 'hospital', 'Hospital'],
  ['extra', 'household', 'Household'], ['extra', 'polls', 'Polls'], ['extra', 'buzz', 'Buzz a neighbour'],
  ['extra', 'nkechi-hello', 'Nkechi chat'], ['extra', 'nkechi-rules', 'Nkechi: rules'], ['extra', 'fm', 'AreaConnector FM'],
  ['extra', 'court-file', 'Estate court: file'], ['extra', 'court-jury', 'Estate court: jury'],
  ['extra', 'court-verdict', 'Estate court: verdict'], ['extra', 'lawyer', 'AI lawyer'],
].map(([kind, id, label]) => ({ value: `${kind}:${id}`, label }));

module.exports = { FEATURE, STEPS, SECTOR, TIP_PHONE, phoneFor, TIP_ACCENT, FUN_ACCENT, SWATCHES, PHONES };
