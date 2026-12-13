// The AI team's thinking: Gemini with a JSON answer, a time limit and one
// retry. Every caller has a plain fallback, so the team keeps working (and
// reporting) when Gemini is off or down.

const { GoogleGenerativeAI } = require('@google/generative-ai');
const { PRODUCT_FACTS } = require('../blogWriter');

const MODEL = process.env.TEAM_MODEL || 'gemini-2.5-flash';
const isAiConfigured = () => Boolean(process.env.GEMINI_API_KEY);

let client;
async function think(prompt, { temperature = 0.7, timeoutMs = 60_000, search = false } = {}) {
  if (!isAiConfigured()) throw new Error('GEMINI_API_KEY not set');
  client = client || new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
  const model = client.getGenerativeModel({
    model: MODEL,
    ...(search ? { tools: [{ googleSearch: {} }] } : {}),
    generationConfig: search ? { temperature } : { responseMimeType: 'application/json', temperature },
  });
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await Promise.race([
        model.generateContent(prompt),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Gemini took too long')), timeoutMs)),
      ]);
      const text = res.response.text().replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
      try { return JSON.parse(text); } catch {
        const m = text.match(/[[{][\s\S]*[\]}]/);
        if (m) return JSON.parse(m[0]);
        throw new Error('Gemini returned no JSON');
      }
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  throw lastErr;
}

const COMPANY = `AreaConnector (area-connector.com) is a young Nigerian startup, founded in Lagos in August 2026 by Michael Orizu. The company's biggest problem right now is LOW VISIBILITY: too few people know it exists. Everything the team does should get more of the right people (estate managers, school owners, university administrators, hotel and hospital managers, industrial site managers) to see it, visit the site, book a demo or start the 14-day free trial.

THE PLAN (set by Michael, 13 December 2026) — every agent works to it:
1. Win Lagos estates first. Goal: 25 paying Lagos estates by 13 March 2027. All marketing, content and sales go behind estates (Lekki–Ajah corridor, Ikoyi, Victoria Island, Magodo, Gbagada, Ikeja GRA, Surulere, Yaba). Schools, universities, hotels, industrial sites and hospitals stay in the product but are not the marketing focus yet.
2. Sell through people who control many sites: facility management companies (one manager runs 10–30 estates), private security companies that guard estates, property developers (bundle AreaConnector at handover), and residents' association chairmen. Not government ministries.
3. Every visitor pass is an advert: passes shared on WhatsApp invite the visitor to get AreaConnector for their own estate.
4. Become the money layer: service charge and levy collection through Paystack is the lock-in.
5. Claim the category: "Nigeria's estate operating system". Proof first (flagship estates, real numbers), then press (TechCabal, Nairametrics, BusinessDay) and professional bodies (NIESV, facility-management associations).
6. Then Abuja and Port Harcourt (months 6–12), then Accra and Nairobi (18–24 months).

Only these product facts are true; never claim anything beyond them:
${PRODUCT_FACTS}

Never invent numbers, customers, testimonials or results. Use the real figures you're given.`;

module.exports = { think, isAiConfigured, COMPANY, MODEL };
