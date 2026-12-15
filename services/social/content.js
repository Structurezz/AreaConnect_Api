// What the daily social posts say. Every claim here comes from the product
// facts in services/blogWriter.js — don't add features, numbers or customer
// stories that aren't true. Images are drawn from these fields (render.js);
// captions are written here in full so they read like a person wrote them.
//
// Formats:
//   feature  one feature: headline, four benefits, a mock of the screen
//   steps    how something works, start to finish, in 3–4 steps
//   journey  a Reel recorded on the real apps (demo site), with voiceover
//   sector   one solution (estates, schools, hospitals…) and six features
//   pricing  live plans from the Plan collection
//   tip      a practical security / management tip (Gemini, or the bank below)
//   fun      a question, this-or-that, relatable moment or finish-the-sentence
//   article  the newest blog article, with its cover photo

const SITE = 'https://area-connector.com';
const TRIAL = '14-day free trial';

const BASE_TAGS = '#AreaConnector #Lagos #Nigeria';

// ── Feature spotlights ─────────────────────────────────────────────
// app: which app the feature lives in (sets the look: Admin green,
// AreaMates indigo, Guard amber). mock: the little screen drawn beside the
// benefits — a title, key/value rows, an optional QR and a status pill.
const FEATURES = [
  {
    key: 'visitor-pass', app: 'AreaMates', icon: 'qr-code', path: '/mates',
    eyebrow: 'AreaMates · Visitor passes',
    headline: 'Invite a guest in seconds.', hl: 'No more calling the gate.',
    sub: 'A QR code and 6-digit code your visitor gets on WhatsApp, with Google Maps directions to the right building.',
    bullets: ['QR code + 6-digit code for every guest', 'Share straight to WhatsApp', 'Directions to the exact gate and building', 'Visitor, delivery and contractor pass types'],
    mock: { title: 'Visitor pass', rows: [['Guest', 'Tunde A.'], ['Code', '482 913'], ['Valid', 'Today, 2pm–6pm'], ['Gate', 'Main gate']], qr: true, status: ['Active', 'good'] },
    caption: `Expecting someone? You shouldn't have to shout your address down the phone or call the gate three times 📞😅

With AreaMates you create a visitor pass in seconds:
✅ A QR code and a 6-digit code for your guest
📲 Share it straight to WhatsApp
🗺️ Google Maps directions to the right gate and building
🚚 Pass types for visitors, deliveries and contractors

Your guest shows the code, the guard scans it, done. Smooth for them, safer for everyone.`,
    tags: '#VisitorManagement #EstateLife #SmartEstate',
  },
  {
    key: 'guard-verify', app: 'Guard', icon: 'shield-check', path: '/guard',
    eyebrow: 'AreaConnector Guard · Gate check-in',
    headline: 'Scan. Verify. Open.', hl: 'One tap at the gate.',
    sub: 'Guards verify every visitor by QR or 6-digit code and check them in and out with a single tap.',
    bullets: ['Verify by QR scan or 6-digit code', 'One-tap check-in and check-out', 'A full entry log, kept automatically', 'Blacklisted visitors flagged "access denied"'],
    mock: { title: 'Pass verified', rows: [['Visitor', 'Ngozi E.'], ['Visiting', 'Block C, Flat 4'], ['Host', 'Mr Okafor'], ['Time in', '3:42 pm']], status: ['Checked in', 'good'] },
    caption: `No more exercise books at the gate 📒❌

AreaConnector Guard turns your gatehouse into a proper checkpoint:
🔍 Verify every visitor by QR code or 6-digit code
👆 Check in and check out with one tap
📋 Every entry logged automatically, with times
⛔ Blacklisted visitors show "access denied" straight away

Your guards know exactly who is expected, and you know exactly who came in.`,
    tags: '#SecurityGuard #GateSecurity #AccessControl',
  },
  {
    key: 'pay-dues', app: 'AreaMates', icon: 'credit-card', path: '/mates',
    eyebrow: 'AreaMates · Payments',
    headline: 'Service charge, paid', hl: 'from your phone.',
    sub: 'Card, bank transfer or USSD through Paystack, with an invoice before and a receipt after. No chasing, no cash.',
    bullets: ['Pay by card, transfer or USSD', 'Invoices and receipts in the app', 'Service charge, levies, fees and bills', 'Managers see who has paid, live'],
    mock: { title: 'Service charge · Q1', rows: [['Amount', '₦150,000'], ['Due', '31 January'], ['Method', 'Bank transfer'], ['Receipt', 'Sent to email']], status: ['Paid', 'good'] },
    caption: `Collecting service charge shouldn't feel like a full-time job 😮‍💨

With AreaConnector, residents pay right inside the AreaMates app:
💳 Card, bank transfer or USSD, powered by Paystack
🧾 An invoice before, a receipt after, both saved in the app
🏘️ Service charge, levies, school or hostel fees and bills
📊 Managers see who has paid in real time

No cash in envelopes, no "I sent it last week", no spreadsheets.`,
    tags: '#ServiceCharge #Paystack #PropertyManagement',
  },
  {
    key: 'sos', app: 'AreaMates', icon: 'siren', path: '/mates',
    eyebrow: 'AreaMates · SOS',
    headline: 'Help is one press away.', hl: 'Security, fire or medical.',
    sub: 'The SOS button alerts the right people at once, and the guard app sounds a siren so nobody misses it.',
    bullets: ['SOS for security, fire or medical', 'Alerts routed to the right staff', 'A siren on the guard app', 'Managers follow it live'],
    mock: { title: 'SOS · Security', rows: [['From', 'Unit 12B'], ['Sent', '11:08 pm'], ['Routed to', 'Gate 1, Patrol'], ['Status', 'Guard on the way']], status: ['Responding', 'warn'] },
    caption: `When something goes wrong, nobody should be scrolling for a phone number 🚨

The SOS button in AreaMates:
🛡️ Security, fire or medical, in one press
📡 The alert goes to the right people at once
🔊 The guard app sounds a siren so it can't be missed
👀 Managers can follow the response live

We hope you never need it. If you do, it's right there.`,
    tags: '#Safety #Emergency #EstateSecurity',
  },
  {
    key: 'personal-safety', app: 'AreaMates', icon: 'map-pin', path: '/mates',
    eyebrow: 'AreaMates · Personal safety',
    headline: '"I\'m being followed."', hl: 'A silent alarm that works.',
    sub: 'Quietly alert security, share your live location with them, and ask the gate to watch for you as you come home.',
    bullets: ['A silent "I\'m being followed" alarm', 'Live location shared with security', 'Gate watch on your way home', 'No noise, no fuss, just help'],
    mock: { title: 'Live location shared', rows: [['With', 'Estate security'], ['Started', '9:47 pm'], ['Gate watch', 'On'], ['ETA', '6 minutes']], status: ['Sharing', 'warn'] },
    caption: `Walking home late and something doesn't feel right? 😟

AreaMates has quiet safety tools for exactly that moment:
🤫 A silent "I'm being followed" alarm to security
📍 Share your live location with the security team
🚪 Gate watch: the gate knows you're on your way in

No loud alarm, no drama. Just people who know to look out for you.`,
    tags: '#PersonalSafety #WomenSafety #SafeCommunities',
  },
  {
    key: 'blacklist', app: 'Guard', icon: 'ban', path: '/guard',
    eyebrow: 'Guard · Blacklist',
    headline: 'Not welcome?', hl: 'The gate already knows.',
    sub: 'Managers blacklist a visitor once, and every guard sees "access denied" the moment the pass is checked.',
    bullets: ['Blacklist a visitor once, centrally', '"Access denied" at every gate', 'No relying on a guard\'s memory', 'Every attempt still logged'],
    mock: { title: 'Access denied', rows: [['Visitor', 'Blacklisted'], ['Reason', 'Set by manager'], ['Gate', 'Back gate'], ['Logged', '4:15 pm']], status: ['Denied', 'bad'] },
    caption: `Shift change at the gate shouldn't mean the new guard has never heard of the person you banned last month 🚫

With AreaConnector:
📝 Managers blacklist a visitor once
⛔ Every guard sees "access denied" the moment the pass is checked
📋 The attempt is still logged, so you know they tried

Security that doesn't depend on who happens to be on duty.`,
    tags: '#AccessControl #GateSecurity #EstateManagement',
  },
  {
    key: 'offline-guard', app: 'Guard', icon: 'wifi-off', path: '/guard',
    eyebrow: 'Guard · Offline mode',
    headline: 'Network down?', hl: 'The gate keeps working.',
    sub: 'The guard app keeps checking visitors in with no signal, then syncs everything once it\'s back.',
    bullets: ['Works with no internet', 'Check-ins saved on the device', 'Syncs automatically when back online', 'Nothing lost from the entry log'],
    mock: { title: 'Offline · 3 waiting', rows: [['Check-ins', 'Saved'], ['Last sync', '2:10 pm'], ['Network', 'None'], ['Next sync', 'When online']], status: ['Will sync', 'warn'] },
    caption: `We all know the network can disappear at the worst time 📶❌

AreaConnector Guard doesn't stop when it does:
📴 Offline mode keeps the gate checking visitors in
💾 Every check-in is saved on the device
🔄 It all syncs automatically once the network is back

Built for how things actually work here, not how they work in a brochure.`,
    tags: '#GateSecurity #BuiltForNigeria #SecurityTech',
  },
  {
    key: 'announcements', app: 'Admin', icon: 'megaphone', path: '/admin',
    eyebrow: 'Admin · Announcements',
    headline: 'Know who actually', hl: 'read your notice.',
    sub: 'Send announcements to everyone at once and see read receipts, so "I didn\'t see it" stops being an excuse.',
    bullets: ['Announcements to every member at once', 'Read receipts for every notice', 'Push notifications on their phones', 'No more lost WhatsApp messages'],
    mock: { title: 'Water tank cleaning', rows: [['Sent to', '214 members'], ['Read', '187'], ['Not yet', '27'], ['Sent', 'Mon, 9:00 am']], status: ['87% read', 'good'] },
    caption: `"Nobody told us!" 🙄 Every manager has heard it.

AreaConnector announcements fix that:
📣 One notice to every member at once
📱 A push notification straight to their phone
👁️ Read receipts, so you can see exactly who has read it

No more notices buried under 300 messages in the WhatsApp group.`,
    tags: '#EstateManagement #Communication #PropertyManagers',
  },
  {
    key: 'households', app: 'AreaMates', icon: 'users', path: '/mates',
    eyebrow: 'AreaMates · Households',
    headline: 'The whole family,', hl: 'one household.',
    sub: 'Add family members to your household with their own access, and decide what each person can do.',
    bullets: ['Family accounts under one household', 'Choose what each person can do', 'Everyone gets their own login', 'One bill, paid by the head of house'],
    mock: { title: 'My household', rows: [['Mrs Adeyemi', 'Full access'], ['Tobi (son)', 'Visitor passes'], ['Aunty Bisi', 'Visitor passes'], ['Driver', 'Gate only']], status: ['4 members', 'good'] },
    caption: `Your spouse, the kids, the aunty staying for a few months: everyone needs to get guests in 🏡

With households in AreaMates:
👨‍👩‍👧 Add family members to your household
🔐 Choose what each person can do
📲 Everyone has their own login
💳 The bill stays with the head of the house

Everyone covered, nobody sharing passwords.`,
    tags: '#FamilyLife #EstateLife #SmartHome',
  },
  {
    key: 'marketplace', app: 'AreaMates', icon: 'shopping-bag', path: '/mates',
    eyebrow: 'AreaMates · Marketplace',
    headline: 'Buy from your neighbours,', hl: 'with escrow.',
    sub: 'A marketplace inside your community. The payment is held safely until the buyer confirms they got the item.',
    bullets: ['Buy and sell inside your community', 'Escrow holds the payment safely', 'Released when the buyer confirms', 'Neighbours you can actually find'],
    mock: { title: 'Order · Standing fan', rows: [['Seller', 'Flat 6, Block A'], ['Price', '₦35,000'], ['Payment', 'Held in escrow'], ['Pickup', 'Today']], status: ['Awaiting pickup', 'warn'] },
    caption: `The best deals are sometimes two doors away 🛍️

The AreaMates marketplace lets people in your community buy and sell to each other:
🏘️ Listings from your own neighbours
🔒 Escrow holds the payment safely
✅ The money is released when the buyer confirms they got it

Small business, side hustle or a clear-out before moving: it all works.`,
    tags: '#Marketplace #SmallBusiness #Community',
  },
  {
    key: 'lounge', app: 'AreaMates', icon: 'message-circle', path: '/mates',
    eyebrow: 'AreaMates · Community lounge',
    headline: 'Your community,', hl: 'in one place.',
    sub: 'A feed, stories, events and polls for the people you live, study or work with. Plus group chat and direct messages.',
    bullets: ['A community feed and stories', 'Events and polls', 'Group chat and direct messages', 'In-app calls between members'],
    mock: { title: 'Poll · End-of-year party', rows: [['Saturday', '62%'], ['Sunday', '31%'], ['Not sure', '7%'], ['Closes', 'Friday']], status: ['118 votes', 'good'] },
    caption: `Communities are more than gates and bills 🎉

The AreaMates lounge brings people together:
📰 A community feed and stories
📅 Events, so everyone knows what's on
🗳️ Polls for quick decisions (Saturday or Sunday for the party?)
💬 Group chat, direct messages and in-app calls

Meet the people you see at the gate every day.`,
    tags: '#Community #EstateLife #Neighbours',
  },
  {
    key: 'roll-call', app: 'Admin', icon: 'clipboard-check', path: '/admin',
    eyebrow: 'Emergency roll-call',
    headline: 'In an emergency,', hl: 'know who is safe.',
    sub: 'Start a roll-call and everyone answers "I\'m safe" or "I need help" from their phone. You see the list fill in, live.',
    bullets: ['Start a roll-call in one tap', '"I\'m safe" or "I need help"', 'See who hasn\'t answered yet', 'Built for drills and real emergencies'],
    mock: { title: 'Roll-call · Fire drill', rows: [["I'm safe", '143'], ['Need help', '2'], ['No answer', '11'], ['Started', '10:02 am']], status: ['Live', 'warn'] },
    caption: `Fire alarm, flood, a security incident: the first question is always "is everyone OK?" 🧯

AreaConnector's emergency roll-call answers it in minutes:
📢 Start a roll-call in one tap
🙋 Everyone answers "I'm safe" or "I need help"
📋 See who still hasn't answered, so you know who to check on

For estates, schools, factories, hostels and hospitals. Run it as a drill before you ever need it for real.`,
    tags: '#EmergencyPreparedness #HSE #Safety',
  },
  {
    key: 'requests', app: 'AreaMates', icon: 'home', path: '/mates',
    eyebrow: 'AreaMates · Requests',
    headline: 'Report it once.', hl: 'Track it till it\'s fixed.',
    sub: 'Repairs, housekeeping, room service, call a nurse, hostel repairs: requests go straight to the right staff.',
    bullets: ['Requests go to the right staff', 'Track progress from your phone', 'Repairs, housekeeping and more', 'No more "who did you tell?"'],
    mock: { title: 'Request · Leaking tap', rows: [['Where', 'Kitchen, Flat 3'], ['Sent', 'Tue, 8:20 am'], ['Assigned', 'Maintenance'], ['Update', 'Plumber at 2pm']], status: ['In progress', 'warn'] },
    caption: `"I told the gateman, who told the caretaker, who forgot." 🔧😩

Requests in AreaMates go straight to the right person:
🛠️ Repairs, housekeeping, room service, sick bay, hostel repairs
👷 Routed to the staff who handle it
📍 Track it from your phone until it's done

Fewer reminders, faster fixes.`,
    tags: '#FacilityManagement #Maintenance #EstateLife',
  },
  {
    key: 'wallet', app: 'Admin', icon: 'wallet', path: '/admin',
    eyebrow: 'Admin · Wallet',
    headline: 'Collected online,', hl: 'withdrawn to your bank.',
    sub: 'Payments land in your AreaConnector wallet, and you withdraw them straight to your bank account.',
    bullets: ['Every payment in one wallet', 'Withdraw straight to your bank', 'Payment schedules that send themselves', 'A clear record for your committee'],
    mock: { title: 'Wallet', rows: [['Balance', '₦2,460,000'], ['This month', '₦1,180,000'], ['Withdrawn', '₦900,000'], ['To', 'GTBank ••••21']], status: ['Withdrawal sent', 'good'] },
    caption: `Collecting money is half the job. Accounting for it is the other half 📒

With the AreaConnector wallet:
💰 Every payment from members in one place
🏦 Withdraw straight to your bank account
🗓️ Payment schedules for service charge, fees and bills
🧾 A clear record when the committee asks

Transparent for residents, simple for managers.`,
    tags: '#FinTech #PropertyManagement #Paystack',
  },
  {
    key: 'nkechi', app: 'AreaMates', icon: 'bot', path: '/mates',
    eyebrow: 'Meet Nkechi',
    headline: 'Your AI assistant,', hl: 'right in the chat.',
    sub: 'Nkechi is AreaConnector\'s built-in AI assistant. Ask questions in the chat and get answers in plain English.',
    bullets: ['Built into the chat', 'Ask in plain English', 'Help with the app, any time', 'No waiting for office hours'],
    mock: { title: 'Nkechi', rows: [['You', 'How do I add my driver?'], ['Nkechi', 'Open Household…'], ['', ''], ['', '']], status: ['Online', 'good'] },
    caption: `Say hello to Nkechi 👋🤖

Nkechi is the AI assistant built into AreaConnector's chat:
💬 Ask questions in plain English
⏰ Get help any time, not just in office hours
📱 Right inside the app you already use

How do I add my driver? When is service charge due? Just ask.`,
    tags: '#AI #PropTech #Nkechi',
  },
  {
    key: 'deliveries', app: 'Guard', icon: 'truck', path: '/guard',
    eyebrow: 'Guard · Deliveries & vehicles',
    headline: 'Every delivery,', hl: 'every vehicle, logged.',
    sub: 'Dispatch riders, suppliers and vehicles in and out, recorded at the gate with times, so nothing goes missing quietly.',
    bullets: ['Delivery passes for riders', 'A vehicle log at the gate', 'Supplier and contractor passes', 'Times in and out, recorded'],
    mock: { title: 'Vehicle log', rows: [['LND 482 XA', 'In 9:14'], ['KJA 119 BC', 'Out 9:40'], ['Dispatch rider', 'In 10:02'], ['Supplier van', 'In 10:15']], status: ['Today: 46', 'good'] },
    caption: `Dispatch riders, suppliers, the water truck, visitors' cars 🛵🚚

AreaConnector Guard keeps track of all of it:
📦 Delivery passes, so riders don't wait at the gate
🚗 A vehicle log with times in and out
🏗️ Supplier and contractor passes

When someone asks "did my package come in?", the answer is one search away.`,
    tags: '#Logistics #GateSecurity #Deliveries',
  },
  {
    key: 'dues-enforcement', app: 'Admin', icon: 'receipt', path: '/estates',
    eyebrow: 'Estates · Dues enforcement',
    headline: 'Fair on everyone', hl: 'who already paid.',
    sub: 'A notice, then a grace period, then a manager-confirmed pause of convenience services that lifts as soon as they pay.',
    bullets: ['An automatic notice first', 'A grace period to pay', 'Convenience services paused, with sign-off', 'Lifted the moment they pay'],
    mock: { title: 'Dues · Unit 7A', rows: [['Notice', 'Sent 1 Mar'], ['Grace ends', '15 Mar'], ['Pause', 'Manager approved'], ['On payment', 'Lifts instantly']], status: ['Grace period', 'warn'] },
    caption: `Why should the people who pay on time carry the people who don't? 🤔

AreaConnector's dues enforcement is firm but fair:
📨 A notice goes out first
⏳ Then a grace period to pay
⏸️ Then a pause of convenience services, only after a manager confirms
✅ Lifted automatically the moment they pay

No shouting matches, no public lists. Just a clear, fair process.`,
    tags: '#ServiceCharge #EstateManagement #Fairness',
  },
  {
    key: 'analytics', app: 'Admin', icon: 'bar-chart-3', path: '/admin',
    eyebrow: 'Admin · Analytics',
    headline: 'See your site', hl: 'at a glance.',
    sub: 'Visitors, payments and alerts in one dashboard, so decisions come from numbers, not guesses.',
    bullets: ['Visitor traffic by day and gate', 'Who has paid and who hasn\'t', 'Alerts and response times', 'Every site in one view on Enterprise'],
    mock: { title: 'This week', rows: [['Visitors', '1,284'], ['Paid', '91%'], ['Alerts', '3 resolved'], ['Busiest gate', 'Main gate']], status: ['Up to date', 'good'] },
    caption: `Running a site on gut feeling is hard work 📊

The AreaConnector dashboard shows you:
🚶 Visitor traffic, by day and by gate
💳 Who has paid and who hasn't
🚨 Alerts and how they were handled
🏢 Every site in one view, on Enterprise

Bring numbers to the next committee meeting, not guesses.`,
    tags: '#Analytics #PropertyManagement #DataDriven',
  },
  {
    key: 'calls', app: 'Guard', icon: 'phone', path: '/guard',
    eyebrow: 'In-app calls',
    headline: 'The gate can call you', hl: 'without your number.',
    sub: 'Guards, managers and members call each other inside the app. Nobody needs to hand out a personal phone number.',
    bullets: ['Gate to resident, in the app', 'No personal numbers shared', 'Managers reach staff instantly', 'Works on iOS, Android and web'],
    mock: { title: 'Incoming call', rows: [['From', 'Main gate'], ['About', 'Your visitor'], ['', ''], ['', '']], status: ['Ringing…', 'good'] },
    caption: `Ever wished the gate didn't need your personal number? 📞

With in-app calls on AreaConnector:
🔔 The gate calls you about your visitor inside the app
🔒 Nobody hands out personal phone numbers
👥 Managers reach guards and staff instantly

Private, quick, and always the right person on the line.`,
    tags: '#Privacy #GateSecurity #SmartEstate',
  },

  // Studio-only features (landing ad studio phones)
  {
    key: 'estate-court', app: 'AreaMates', path: '/mates', eyebrow: 'Estate court',
    caption: `Noisy generator next door? Parking wars? 🚗⚡ Some disputes need more than a shouting match at the gate.

AreaConnector's estate court lets neighbours settle things fairly:
⚖️ File a case in the app in minutes
🗣️ Both sides tell their story
📍 Track every stage, live

Out in the open, by your own rules, without the drama.`,
    tags: '#EstateLife #Community #Neighbours',
  },
  {
    key: 'court-jury', app: 'AreaMates', path: '/mates', eyebrow: 'Estate court · Jury',
    caption: `Who decides when neighbours disagree? Your neighbours do 👥⚖️

In AreaConnector's estate court:
🎲 A jury of neighbours is chosen at random
🔒 They hear both sides and vote privately
📊 Results update live

Fair, transparent and decided by the community.`,
    tags: '#Community #EstateManagement #Fairness',
  },
  {
    key: 'ai-lawyer', app: 'AreaMates', path: '/mates', eyebrow: 'Estate court · AI lawyer',
    caption: `Not sure where you stand in a dispute? Ask your AI lawyer first 🧑‍⚖️🤖

Inside AreaConnector's estate court:
🤫 A private consultation
📜 Advice based on your estate's own constitution
🤝 A settlement suggested before it goes further

Sometimes the best case is the one you never need to file.`,
    tags: '#AI #EstateLife #Community',
  },
  {
    key: 'ask-nkechi', app: 'AreaMates', path: '/mates', eyebrow: 'Nkechi · Your rules',
    caption: `Can I park there? Are pets allowed? What time is quiet time? 🤔

Just ask Nkechi 👋
📜 She explains your site's constitution in plain words
🐶 Parking, pets, noise and more
⏰ Any time, day or night

No more digging through a PDF nobody can find.`,
    tags: '#AI #Nkechi #EstateLife',
  },
  {
    key: 'estate-fm', app: 'AreaMates', path: '/mates', eyebrow: 'AreaConnector FM',
    caption: `Your site has its own radio station 📻🎶

AreaConnector FM brings the community together:
🎧 Live DJ shows from your neighbours
🎙️ Community podcasts
📱 Tune in from anywhere, right in the app

Owambe playlist on Saturday? We've got you.`,
    tags: '#Community #Music #EstateLife',
  },
  {
    key: 'buzz', app: 'AreaMates', path: '/mates', eyebrow: 'Buzz a neighbour',
    caption: `Haven't seen Mama Tunde from Block B in a few days? 💛

With AreaConnector you can check in with one tap:
👋 Send a gentle buzz to a neighbour
📞 Free in-app calls to people on your site
👵 Perfect for keeping an eye on elderly neighbours

Good neighbours look out for each other.`,
    tags: '#Community #Neighbours #Care',
  },
  {
    key: 'polls', app: 'AreaMates', path: '/mates', eyebrow: 'Polls',
    caption: `New gate colour? Party on Saturday or Sunday? Let everyone vote 🗳️

Polls in AreaConnector:
✅ One member, one vote
📊 Live results everyone can see
📅 Close on the date you choose

Decisions everyone can live with, without the 500-message debate.`,
    tags: '#Community #Polls #EstateManagement',
  },
  {
    key: 'every-site', app: 'Admin', path: '', eyebrow: 'Every kind of site',
    caption: `One platform, every kind of site 🏘️🎓🏫🏨🏭🏥

AreaConnector works for:
🏘️ Estates
🎓 Universities and polytechnics
🏫 Primary and secondary schools
🏨 Hotels
🏭 Factories, plants and offices
🏥 Hospitals

Each one gets its own words and features: residents or students, units or wards, service charge or school fees.`,
    tags: '#PropTech #Security #Nigeria',
  },
];

// ── How it works (journeys) ────────────────────────────────────────
const STEPS = [
  {
    key: 'visitor-journey', icon: 'door-open', path: '/mates',
    eyebrow: 'How it works · Visitors',
    headline: 'From invite to gate', hl: 'in under a minute.',
    steps: [
      ['Create a pass', 'In AreaMates, add your guest\'s name and time. A QR and 6-digit code are made.'],
      ['Share on WhatsApp', 'Your guest gets the code plus Google Maps directions to the right gate.'],
      ['Scan at the gate', 'The guard scans or types the code and sees who they\'re visiting.'],
      ['You\'re notified', 'Checked in with one tap, logged with the time, and you know they\'ve arrived.'],
    ],
    caption: `How does a visitor get in with AreaConnector? Here's the whole journey 👇

1️⃣ You create a pass in AreaMates: name and time. A QR code and a 6-digit code are made for you.
2️⃣ You share it on WhatsApp, with Google Maps directions to the right gate and building.
3️⃣ At the gate, the guard scans the QR or types the code, and sees exactly who they're visiting.
4️⃣ One tap checks them in, the time is logged, and you know they've arrived.

No calling the gate, no "who you come see?", no guesswork.`,
    tags: '#VisitorManagement #HowItWorks #SmartEstate',
  },
  {
    key: 'payment-journey', icon: 'credit-card', path: '/admin',
    eyebrow: 'How it works · Payments',
    headline: 'Collecting dues,', hl: 'without the chasing.',
    steps: [
      ['Set a payment schedule', 'Managers set service charge, levies, fees or bills once, with due dates.'],
      ['Members get an invoice', 'Everyone sees what they owe in AreaMates, with reminders.'],
      ['Pay with Paystack', 'Card, bank transfer or USSD, from their phone. A receipt arrives straight away.'],
      ['Withdraw to your bank', 'The money is in your wallet; withdraw it to the site\'s bank account.'],
    ],
    caption: `What does collecting service charge look like on AreaConnector? 💳

1️⃣ The manager sets a payment schedule once: service charge, levies, fees or bills, with due dates.
2️⃣ Every member sees an invoice in AreaMates, with reminders.
3️⃣ They pay by card, bank transfer or USSD through Paystack, and get a receipt instantly.
4️⃣ The money lands in your wallet, and you withdraw it to your bank account.

Paid, recorded and accounted for, without a single envelope.`,
    tags: '#ServiceCharge #Paystack #PropertyManagement',
  },
  {
    key: 'sos-journey', icon: 'siren', path: '/guard',
    eyebrow: 'How it works · Emergencies',
    headline: 'When someone presses SOS,', hl: 'here\'s what happens.',
    steps: [
      ['They press SOS', 'Security, fire or medical, from AreaMates, in one press.'],
      ['The right people are alerted', 'The alert is routed to the staff on duty for that kind of emergency.'],
      ['The siren sounds', 'The guard app sounds a siren so the alert can\'t be missed.'],
      ['Managers follow it live', 'Everyone can see the alert is being handled, from start to finish.'],
    ],
    caption: `Seconds matter in an emergency. Here's what happens when someone presses SOS on AreaConnector 🚨

1️⃣ They press SOS in AreaMates: security, fire or medical.
2️⃣ The alert is routed to the right staff on duty.
3️⃣ The guard app sounds a siren so nobody misses it.
4️⃣ Managers follow the response live until it's resolved.

Help that's organised, not improvised.`,
    tags: '#Safety #Emergency #SecurityTech',
  },
  {
    key: 'hotel-journey', icon: 'bed-double', path: '/hotels',
    eyebrow: 'How it works · Hotels',
    headline: 'A guest stay,', hl: 'check-in to check-out.',
    steps: [
      ['Check the guest in', 'The front desk starts the stay; the guest gets access and visitor passes.'],
      ['Requests from the room', 'Housekeeping and room service requests go straight to the right team.'],
      ['Extend or end a stay', 'The live room board shows every room; extend or end a stay in a tap.'],
      ['Access ends on its own', 'At check-out, the guest\'s access and visitor passes end automatically.'],
    ],
    caption: `What a guest stay looks like on AreaConnector 🏨

1️⃣ The front desk checks the guest in, and their access and visitor passes start.
2️⃣ Housekeeping and room-service requests go straight from the guest to the right team.
3️⃣ The live room board shows every room; extend or end a stay in a tap.
4️⃣ At check-out, access and visitor passes end automatically.

No forgotten passes, no guests' visitors wandering in after they've left.`,
    tags: '#Hospitality #HotelManagement #NigeriaHotels',
  },
];

// ── Journey Reels: screen recordings of the real apps ──────────────
// Recorded on the AreaConnector demo site (services/social/journeys.js).
// steps: the key the studio falls back to if the demo site isn't set up.
const JOURNEYS = [
  {
    key: 'visitor', steps: 'visitor-journey', path: '/mates',
    eyebrow: 'Real app · Visitor pass to gate check-in',
    caption: `This is the real AreaConnector app, start to finish: a guest invited, checked in at the gate, and the host told they've arrived 👇

1️⃣ In AreaMates, tap Invite and type your guest's name. That's it.
2️⃣ A pass is made instantly: a QR code and a 6-digit code 🔐
3️⃣ Share it on WhatsApp in one tap, with directions to the gate 📲
4️⃣ At the gate, the guard types the code (or scans the QR) and sees exactly who they're visiting 🛡️
5️⃣ One tap checks them in, and the time is logged ⏱️
6️⃣ Back in AreaMates, you see they've arrived ✅

No calling the gate, no "who you come see?", no exercise book. Under a minute, for real.`,
    tags: '#VisitorManagement #HowItWorks #SmartEstate #EstateLife',
  },
  {
    key: 'dues', steps: 'payment-journey', path: '/mates',
    eyebrow: 'Real app · Paying service charge',
    caption: `What paying service charge looks like in the real AreaMates app 💳👇

1️⃣ Open Payments and see exactly what you owe, with due dates
2️⃣ Every bill comes with a proper invoice 🧾
3️⃣ Tap Pay, check the details, and pay by card, bank transfer or USSD through Paystack
4️⃣ Your receipt is saved in the app, ready whenever the committee asks 📂

Managers see who has paid in real time, and the money lands in the estate wallet. No envelopes, no "I sent it last week", no spreadsheets.`,
    tags: '#ServiceCharge #Paystack #PropertyManagement #EstateLife',
  },
  {
    key: 'sos', steps: 'sos-journey', path: '/mates',
    eyebrow: 'Real app · SOS to the guard',
    caption: `Seconds matter. Here's what really happens when a resident presses SOS on AreaConnector 🚨👇

1️⃣ The resident presses SOS in AreaMates and confirms
2️⃣ The guard's phone sounds a siren at once, showing who raised it and where 🔊
3️⃣ The guard taps "I'm on it", and the resident knows help is coming 🏃🏽‍♂️
4️⃣ Once it's handled, it's resolved, and managers can follow every step live 👀

We hope you never need it. If you do, it's one press away.`,
    tags: '#Safety #Emergency #EstateSecurity #SecurityTech',
  },
  {
    key: 'day', steps: 'visitor-journey', path: '/mates', daily: true,
    eyebrow: 'Real app · A day at the estate (2 min)',
    caption: `Meet Tolu. Tolu's estate runs on AreaConnector, and this is the real app: no mockups, no actors, just real taps 👇

1️⃣ Service charge is due. Tolu opens AreaMates, sees the invoice and pays by card, transfer or USSD. The receipt is saved right there 🧾
2️⃣ A friend is coming. One tap makes a pass with a QR and a 6-digit code, shared on WhatsApp. Musa at the gate checks the code and they're in. Tolu knows the moment they arrive ✅
3️⃣ Something goes wrong. Tolu presses SOS. Musa's phone sounds a siren straight away, Musa taps "I'm on it", and the manager follows it live 🚨

Payments, visitors and safety for your whole estate, in one app.`,
    tags: '#DayInTheLife #SmartEstate #EstateLife #Lagos',
  },
];

// ── Solutions ───────────────────────────────────────────────────────
// tiles: [icon, title, one line]. Six per sector.
const SECTORS = [
  {
    key: 'estate', label: 'Estates', icon: 'building-2', path: '/estates',
    eyebrow: 'For estates',
    headline: 'Run your estate', hl: 'from one app.',
    sub: 'For estate managers, residents\' associations and property managers across Nigeria.',
    tiles: [
      ['qr-code', 'Visitor passes', 'QR and 6-digit codes on WhatsApp'],
      ['credit-card', 'Service charge', 'Card, transfer or USSD via Paystack'],
      ['receipt', 'Dues enforcement', 'Notice, grace, then a fair pause'],
      ['users', 'Households', 'Family members with their own access'],
      ['siren', 'SOS & safety', 'Security, fire and medical alerts'],
      ['megaphone', 'Announcements', 'With read receipts'],
    ],
    caption: `Estate managers, this one's for you 🏘️

AreaConnector puts your whole estate in one app:
🎟️ Visitor passes with QR and 6-digit codes, shared on WhatsApp
💳 Service charge and levies paid by card, transfer or USSD
⚖️ Dues enforcement: notice, grace period, then a fair pause that lifts on payment
👨‍👩‍👧 Households, so families each have their own access
🚨 SOS for security, fire and medical
📣 Announcements with read receipts

Residents get AreaMates, guards get the Guard app, you get the dashboard.`,
    tags: '#EstateManagement #LagosEstates #ResidentsAssociation',
  },
  {
    key: 'university', label: 'Universities', icon: 'graduation-cap', path: '/universities',
    eyebrow: 'For universities & polytechnics',
    headline: 'A safer campus,', hl: 'hall by hall.',
    sub: 'For student affairs, hall wardens, porters and campus security.',
    tiles: [
      ['clock', 'Hostel visiting hours', 'Enforced at the hall door'],
      ['user-check', 'ID checks', 'Matric-number checks at the gate'],
      ['map-pin', 'Campus map', 'Directions to the right hall'],
      ['credit-card', 'Hostel fees', 'Paid in the app with receipts'],
      ['home', 'Hostel repairs', 'Requests to the right porter'],
      ['clipboard-check', 'Roll-call', '"I\'m safe" in an emergency'],
    ],
    caption: `Running halls of residence for thousands of students? 🎓

AreaConnector for universities and polytechnics:
🕐 Hostel visiting hours, enforced at the hall door
🪪 Matric-number ID checks at the gate
🗺️ A campus map that sends visitors to the right hall
💳 Hostel fees paid in the app, with receipts
🔧 Hostel repair requests straight to porters and wardens
📋 Emergency roll-call: students answer "I'm safe" or "I need help"

Safer halls, calmer wardens, happier parents.`,
    tags: '#Campus #StudentLife #HigherEducation',
  },
  {
    key: 'school', label: 'Schools', icon: 'school', path: '/schools',
    eyebrow: 'For primary & secondary schools',
    headline: 'Every child goes home', hl: 'with the right person.',
    sub: 'For school owners, administrators, teachers, gate security and parents.',
    tiles: [
      ['baby', 'Authorised pickup', 'Passes that show the child and class'],
      ['users', 'Parents linked', 'Guardians linked to their children'],
      ['credit-card', 'School fees', 'Paid by card, transfer or USSD'],
      ['clock', 'Staff shift check', 'Who\'s on site, and when'],
      ['heart-pulse', 'Sick bay', 'Requests from class to the nurse'],
      ['megaphone', 'Announcements', 'Every parent, read receipts'],
    ],
    caption: `"Who is picking up today?" should never be a guessing game at the school gate 🏫

AreaConnector for primary and secondary schools:
🧒 Authorised pickup passes that show the child and their class
👨‍👩‍👧 Parents and guardians linked to their children
💳 School fees paid in the app with receipts
🕐 Staff shift check
🩺 Sick bay requests
📣 Announcements to every parent, with read receipts

Peace of mind for parents, order at the gate.`,
    tags: '#SchoolSafety #NigerianSchools #Parents',
  },
  {
    key: 'hotel', label: 'Hotels', icon: 'hotel', path: '/hotels',
    eyebrow: 'For hotels',
    headline: 'Guests, rooms and visitors,', hl: 'in perfect order.',
    sub: 'For hotel owners, general managers, front desk, security and housekeeping.',
    tiles: [
      ['bed-double', 'Guest stays', 'Check-in to check-out, tracked'],
      ['bar-chart-3', 'Live room board', 'Every room at a glance'],
      ['key-round', 'Access that ends', 'Passes stop at check-out'],
      ['sparkles', 'Housekeeping', 'Requests straight from rooms'],
      ['bell', 'Room service', 'Orders routed to the right team'],
      ['shield-check', 'Gate security', 'Visitors verified by QR or code'],
    ],
    caption: `Hoteliers: how many of your guests' visitors are still walking in after check-out? 🏨

AreaConnector for hotels:
🛏️ Guest stays from check-in to check-out
📊 A live room board: every room at a glance
🔑 Access and visitor passes end automatically at check-out
🧹 Housekeeping and room-service requests from the room
🛡️ Visitors verified at the gate by QR or code

A calmer front desk and a safer property.`,
    tags: '#Hospitality #HotelManagement #NigeriaHotels',
  },
  {
    key: 'industrial', label: 'Industrial sites', icon: 'factory', path: '/industries',
    eyebrow: 'For factories, plants & offices',
    headline: 'Contractors in,', hl: 'safety first.',
    sub: 'For facility managers, HSE and safety officers, HR and site security.',
    tiles: [
      ['hard-hat', 'Safety induction', 'Contractors inducted at the gate'],
      ['truck', 'Deliveries & vehicles', 'Logged in and out with times'],
      ['clock', 'Shift check', 'Who\'s on site, right now'],
      ['siren', 'Incident reporting', 'Hazards reported from a phone'],
      ['clipboard-check', 'Emergency roll-call', 'Everyone accounted for'],
      ['users', 'Departments', 'Employees grouped by department'],
    ],
    caption: `Who is on your site right now, and have they all been inducted? 🏭

AreaConnector for industrial sites and offices:
🦺 Contractor and supplier passes with safety induction at the gate
🚚 Deliveries and vehicle log, in and out
🕐 Staff shift check
⚠️ Incident and hazard reporting from any phone
📋 Emergency roll-call, so everyone is accounted for
🏢 Employees organised by department

Built with HSE officers in mind.`,
    tags: '#HSE #FacilityManagement #WorkplaceSafety',
  },
  {
    key: 'hospital', label: 'Hospitals', icon: 'hospital', path: '/hospitals',
    eyebrow: 'For hospitals',
    headline: 'Calmer wards,', hl: 'safer visiting hours.',
    sub: 'For hospital administrators, nurses, security and patients\' families.',
    tiles: [
      ['clock', 'Visiting hours', 'With a per-patient visitor limit'],
      ['user-check', 'Patient-visit passes', 'Families verified at the gate'],
      ['heart-pulse', 'Care teams', 'Doctors and nurses per patient'],
      ['bell', 'Call a nurse', 'Requests from the bedside'],
      ['calendar-days', 'Admission & discharge', 'Dates that govern access'],
      ['ambulance', 'Emergency alerts', 'Routed to the right staff'],
    ],
    caption: `Too many visitors at one bedside? Visitors after hours? 🏥

AreaConnector for hospitals:
🕐 Visiting hours with a per-patient visitor limit (overrides need a logged reason)
🎟️ Patient-visit passes, verified at the gate
🩺 Care teams of doctors and nurses for each patient
🔔 Call-a-nurse requests
📅 Admission and discharge dates that govern access
🚑 Emergency alerts routed to the right staff

Rest for patients, order for staff, reassurance for families.`,
    tags: '#Healthcare #HospitalManagement #PatientSafety',
  },
];

// ── Tips (fallback bank; Gemini writes fresh ones when it's available) ──
const TIP_CATEGORIES = ['Security', 'Management', 'Payments', 'Community', 'Safety'];
const TIPS = [
  { category: 'Security', headline: 'Never let a visitor in on "I know the person".', points: ['Ask the host to confirm, every time', 'Use a pass code, not a description', 'Log the time in and out'] },
  { category: 'Security', headline: 'Change gate shift handovers into a 5-minute briefing.', points: ['Who is expected today', 'Who is blacklisted', 'Anything unusual from the last shift'] },
  { category: 'Security', headline: 'Deliveries are the easiest way in. Treat them like visitors.', points: ['Riders wait at the gate, not at the door', 'The resident confirms the order', 'Note the plate number of every bike'] },
  { category: 'Safety', headline: 'Run a roll-call drill before you ever need one.', points: ['Pick a quiet morning and announce it', 'Time how long it takes to account for everyone', 'Follow up with everyone who didn\'t answer'] },
  { category: 'Safety', headline: 'Make sure every guard knows where the fire points are.', points: ['Walk new guards round on day one', 'Keep extinguisher checks on a schedule', 'Post emergency numbers at the gatehouse'] },
  { category: 'Management', headline: 'Announce it once, in one place.', points: ['WhatsApp groups bury important notices', 'Use one official channel for notices', 'Check who has actually read it'] },
  { category: 'Management', headline: 'Write down your estate rules and share them.', points: ['Residents can\'t follow rules they\'ve never seen', 'Upload the constitution where everyone can find it', 'Point to it when disputes come up'] },
  { category: 'Payments', headline: 'Make service charge easy to pay, and it gets paid.', points: ['Offer card, transfer and USSD', 'Send the invoice before the due date', 'Send a receipt the moment it\'s paid'] },
  { category: 'Payments', headline: 'Show residents where their money goes.', points: ['Share a simple breakdown each quarter', 'Keep receipts for every expense', 'Transparency makes the next collection easier'] },
  { category: 'Community', headline: 'People look after places where they know their neighbours.', points: ['Hold one community event a quarter', 'Welcome new residents properly', 'Use polls so everyone has a say'] },
  { category: 'Safety', headline: 'Walking home late? Tell someone you\'re on your way.', points: ['Share your live location with security', 'Let the gate know you\'re coming', 'Keep your phone charged and in hand'] },
  { category: 'Security', headline: 'A blacklist only works if every guard can see it.', points: ['Keep one central list, not one per gate', 'Record the reason and the date', 'Review it every few months'] },
];

// ── Fun posts (fallback bank; Gemini writes fresh ones when it's available) ──
const FUN_KINDS = {
  question:   { label: 'Question of the day' },
  thisorthat: { label: 'This or that?' },
  relatable:  { label: 'We\'ve all been there' },
  fillblank:  { label: 'Finish the sentence' },
};
const FUN_ORDER = ['question', 'thisorthat', 'relatable', 'fillblank'];
const FUN = {
  question: [
    { headline: 'What\'s the one thing every estate should have?', sub: 'Tell us in the comments' },
    { headline: 'What\'s the funniest excuse a visitor has given at your gate?', sub: 'We need to hear this' },
    { headline: 'Best thing about your neighbourhood, in one word?', sub: 'Go!' },
    { headline: 'If you ran your estate for one day, what would you change first?', sub: 'Drop it below' },
  ],
  thisorthat: [
    { headline: 'Settle this once and for all', options: ['Estate WhatsApp group', 'A proper app'] },
    { headline: 'Which would you rather?', options: ['Call the gate', 'Send a QR code'] },
    { headline: 'Paying service charge', options: ['Bank transfer', 'USSD'] },
    { headline: 'Your ideal Saturday at home', options: ['Estate party', 'Quiet indoors'] },
  ],
  relatable: [
    { headline: 'Visitor: "I\'m at the gate." Also visitor: at the wrong estate.', sub: 'Google Maps directions, anyone?' },
    { headline: 'When the estate WhatsApp group has 400 new messages and none of them are the notice you needed.', sub: 'We feel you.' },
    { headline: '"Who you come see?" "My guy." "Which guy?" "The one wey dey inside."', sub: 'Every gate, every day.' },
    { headline: 'That moment the dispatch rider calls you for the fifth time from outside the gate.', sub: 'Delivery passes exist for a reason.' },
  ],
  fillblank: [
    { headline: 'The best thing about living in my area is ______', sub: 'Finish the sentence in the comments' },
    { headline: 'My estate WhatsApp group is mostly ______', sub: 'Be honest 😂' },
    { headline: 'The one rule every estate should have is ______', sub: 'Tell us yours' },
    { headline: 'A good neighbour always ______', sub: 'Finish the sentence below' },
  ],
};

const featureByKey = (k) => FEATURES.find((f) => f.key === k);
const stepsByKey = (k) => STEPS.find((s) => s.key === k);
const sectorByKey = (k) => SECTORS.find((s) => s.key === k);
const journeyByKey = (k) => JOURNEYS.find((j) => j.key === k);

// Topics for a format, for rotation and the admin's topic picker.
function topicsFor(format) {
  if (format === 'feature') return FEATURES.map(({ key, eyebrow }) => ({ key, label: eyebrow }));
  if (format === 'steps') return STEPS.map(({ key, eyebrow }) => ({ key, label: eyebrow }));
  if (format === 'sector') return SECTORS.map(({ key, label }) => ({ key, label }));
  if (format === 'journey') return JOURNEYS.map(({ key, eyebrow }) => ({ key, label: eyebrow }));
  if (format === 'tip') return TIP_CATEGORIES.map((c) => ({ key: c.toLowerCase(), label: c }));
  if (format === 'fun') return FUN_ORDER.map((k) => ({ key: k, label: FUN_KINDS[k].label }));
  return [];
}

module.exports = {
  SITE, TRIAL, BASE_TAGS, FEATURES, STEPS, JOURNEYS, SECTORS, TIPS, TIP_CATEGORIES, FUN, FUN_KINDS, FUN_ORDER,
  featureByKey, stepsByKey, sectorByKey, journeyByKey, topicsFor,
};
