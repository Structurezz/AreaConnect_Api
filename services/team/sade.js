// Sade, lead researcher (Sales office, works for Tunde). Her one job is
// volume with no guesses: 100–200 fresh, verified leads every day across
// every kind of site AreaConnector serves (estates, schools, universities,
// hotels, hospitals, industrial sites), Lagos first, then Abuja, Port
// Harcourt and Ibadan. Every 20 minutes, around the clock, she runs three
// searches at once (leadFinder.js: real organisations with their own
// website, the named head, and only addresses their site publishes). Tunde
// emails them (outreach) and follows up; Funmi checks every batch.

const Prospect = require('../../models/Prospect');
const AppConfig = require('../../models/AppConfig');
const { isAiConfigured } = require('./brain');

const DAY = 864e5;
const CURSOR_KEY = 'team.sade.cursor';
const TARGET = { min: 100, max: 200 };
const lagosDayStart = (now) => new Date(Date.UTC(...new Date(+now + 36e5).toISOString().slice(0, 10).split('-').map((x, i) => (i === 1 ? Number(x) - 1 : Number(x)))) - 36e5);

// Who to look for, by the kind of site they run.
const CHANNELS = [
  { sector: 'estate', types: ['estate_manager'], roles: ['Managing Director', 'Facility Manager', 'Head of Operations', 'CEO'], keywords: 'facility management companies managing residential estates' },
  { sector: 'estate', types: ['security_company'], roles: ['Managing Director', 'CEO', 'Head of Operations', 'Founder'], keywords: 'private security companies guarding gated estates' },
  { sector: 'estate', types: ['developer'], roles: ['CEO', 'Managing Director', 'Founder', 'Director'], keywords: 'real estate developers building gated estates' },
  { sector: 'estate', types: ['property_company'], roles: ['Managing Director', 'Principal Partner', 'Head of Property Management'], keywords: 'estate surveyors and property management firms' },
  { sector: 'school', types: ['school'], roles: ['Proprietor', 'Proprietress', 'Principal', 'Head Teacher', 'Director', 'Administrator'], keywords: 'private primary and secondary schools', dirs: 'school websites, Google Maps, Schoolings, NAPPS listings, news', sharedOk: true },
  { sector: 'university', types: ['university'], roles: ['Registrar', 'Chief Security Officer', 'Director of Works', 'Dean of Student Affairs', 'Bursar'], keywords: 'private universities, polytechnics and colleges', dirs: 'the institutions\' own websites, NUC listings, news' },
  { sector: 'hotel', types: ['hotel'], roles: ['General Manager', 'Managing Director', 'Owner', 'Operations Manager'], keywords: 'hotels, serviced apartments and short-let operators', dirs: 'the hotels\' own websites, Google Maps, news', sharedOk: true },
  { sector: 'hospital', types: ['hospital'], roles: ['Medical Director', 'Chief Medical Director', 'Administrator', 'Hospital Manager'], keywords: 'private hospitals and specialist clinics', dirs: 'the hospitals\' own websites, Google Maps, HEFAMAA listings, news', sharedOk: true },
  { sector: 'industrial', types: ['industrial'], roles: ['Factory Manager', 'HSE Manager', 'Head of Security', 'Facility Manager', 'HR Manager', 'Managing Director'], keywords: 'factories, manufacturing plants, warehouses and business parks', dirs: 'company websites, MAN (Manufacturers Association of Nigeria) listings, LinkedIn, news' },
].map((c) => ({ ...c, by: 'Sade' }));

// Where: Lagos first (half the searches), then the next cities in the plan.
const LAGOS = ['Lekki', 'Ajah', 'Ikoyi', 'Victoria Island', 'Magodo', 'Gbagada', 'Ikeja', 'Surulere', 'Yaba', 'Sangotedo', 'Festac', 'Ikorodu'];
const OTHERS = [['Maitama', 'Abuja'], ['Wuse', 'Abuja'], ['Gwarinpa', 'Abuja'], ['Asokoro', 'Abuja'], ['Lugbe', 'Abuja'], ['Jabi', 'Abuja'],
  ['GRA', 'Port Harcourt'], ['Trans-Amadi', 'Port Harcourt'], ['Rumuola', 'Port Harcourt'], ['Bodija', 'Ibadan'], ['Jericho', 'Ibadan'], ['Ring Road', 'Ibadan']];
const PLACES = LAGOS.flatMap((a, i) => [{ area: a, state: 'Lagos' }, { area: OTHERS[i][0], state: OTHERS[i][1] }]);

// The searches for one run: the next three channel × place pairs.
async function nextSearches(n = 3) {
  const cur = Number((await AppConfig.findOne({ key: CURSOR_KEY }).lean())?.value || 0);
  await AppConfig.updateOne({ key: CURSOR_KEY }, { $set: { value: cur + n } }, { upsert: true });
  return Array.from({ length: n }, (_, k) => {
    const i = cur + k;
    return { channel: CHANNELS[i % CHANNELS.length], ...PLACES[((i % CHANNELS.length) * 5 + Math.floor(i / CHANNELS.length)) % PLACES.length] };
  });
}

const sade = {
  key: 'sade', name: 'Sade', role: 'Lead researcher', color: '#f97316',
  expertise: `How you work: you're a B2B lead researcher in Tunde's sales office. You find real organisations that run sites AreaConnector serves (gated estates and the companies that manage, guard and build them; private schools; universities and polytechnics; hotels and short-lets; private hospitals and clinics; factories, warehouses and business parks), in Lagos first, then Abuja, Port Harcourt and Ibadan. For each you get the named head (proprietor, MD, GM, medical director, registrar, facility or HSE manager) and only an email address their own website publishes. You never guess an address: guessed addresses bounce and get our emails sent to spam. Volume matters (100–200 new leads a day) but a bounced email costs more than a missed lead.`,
  mission: 'Finds 100–200 fresh, verified leads every day across every site type we serve (estates, schools, universities, hotels, hospitals, industrial), Lagos first then Abuja, Port Harcourt and Ibadan, for Tunde to email and follow up.',
  jobs: [
    {
      key: 'lead-sweep', title: 'Find fresh leads (every site type, every target city)', every: 40, assignable: true,
      inputs: 'sector (estate|school|university|hotel|hospital|industrial, optional), area (optional, e.g. "Lekki"), state (optional, e.g. "Lagos")',
      async run(ctx, input = {}) {
        if (!isAiConfigured()) return { summary: 'Skipped: Gemini is off' };
        const today = await Prospect.countDocuments({ createdAt: { $gte: lagosDayStart(ctx.now) } });
        if (today >= TARGET.max && !input.sector) return { summary: `${today} new leads today, past the ${TARGET.max} a day ceiling; Tunde is emailing them` };
        const { findLeads } = require('./leadFinder');
        let searches = await nextSearches(3);
        if (input.sector) {
          const chans = CHANNELS.filter((c) => c.sector === input.sector);
          if (chans.length) searches = searches.map((s, k) => ({ ...s, channel: chans[k % chans.length], ...(input.area ? { area: String(input.area).slice(0, 60), state: String(input.state || 'Lagos').slice(0, 40) } : {}) }));
        }
        const runs = await Promise.all(searches.map((s) => findLeads({ channel: s.channel, area: s.area, state: s.state, want: 12, type: s.channel.types[0] })
          .then((r) => ({ ...s, ...r })).catch((err) => ({ ...s, added: 0, ready: 0, error: err.message }))));
        const added = runs.reduce((n, r) => n + (r.added || 0), 0);
        const ready = runs.reduce((n, r) => n + (r.ready || 0), 0);
        const where = runs.map((r) => `${r.channel.sector} in ${r.area}${r.state !== r.area ? `, ${r.state}` : ''}: ${r.added || 0}`).join('; ');
        if (added) ctx.log('insight', `Found ${added} new leads (${ready} ready to email): ${runs.flatMap((r) => (r.data || []).slice(0, 2)).slice(0, 5).map((p) => `${p.name} (${p.company}, ${p.city})`).join(', ')}`);
        return { summary: `Found ${added} new leads, ${ready} ready to email (${where}) · ${today + added} today, target ${TARGET.min}–${TARGET.max}`, result: { added, ready, today: today + added, runs: runs.map((r) => ({ sector: r.channel.sector, area: r.area, state: r.state, added: r.added || 0, error: r.error })) } };
      },
    },
    {
      // A lead with only the company's shared inbox gets a search for the
      // head's own published address (Tunde's direct-emails job, in Sade's
      // lane so it runs all day). Found or not, the lead is then ready:
      // the shared inbox the company publishes is real and doesn't bounce.
      key: 'own-addresses', title: 'Find the heads\' own email addresses', every: 60,
      run: (ctx, input) => require('./agents').findJob('tunde', 'direct-emails').run(ctx, input),
    },
    {
      key: 'lead-report', title: 'Count today\'s leads against the 100–200 target', at: ['21:30'],
      async run(ctx) {
        const since = lagosDayStart(ctx.now);
        const rows = await Prospect.aggregate([{ $match: { createdAt: { $gte: since } } }, { $group: { _id: '$sector', n: { $sum: 1 } } }]);
        const total = rows.reduce((n, r) => n + r.n, 0);
        const emailed = await Prospect.countDocuments({ emailSentAt: { $gte: since } });
        const by = rows.map((r) => `${r._id || 'estate'} ${r.n}`).join(', ') || 'none';
        const line = `Leads today: ${total} (${by}); Tunde emailed ${emailed}. Target ${TARGET.min}–${TARGET.max} a day${total < TARGET.min ? ': below target' : ''}`;
        ctx.log(total < TARGET.min ? 'alert' : 'insight', line);
        return { summary: line, result: { total, emailed, bySector: rows } };
      },
    },
  ],
};

module.exports = { sade, CHANNELS, PLACES, TARGET, lagosDayStart };
