require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const { sendPitchEmail } = require('../services/emailService');

const to      = process.argv[2] || 'donmissile@gmail.com';
const name    = process.argv[3] || 'Michael Orizu';
const title   = process.argv[4] || '';
const company = process.argv[5] || 'AreaConnector Test Estate';
const city    = process.argv[6] || 'Lagos';

(async () => {
  console.log(`Sending pitch test to ${to}…`);
  try {
    const r = await sendPitchEmail({ to, name, title, company, city });
    console.log('Result:', r);
  } catch (err) {
    console.error('Send failed:', err.message);
    process.exit(1);
  }
})();
