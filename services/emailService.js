const { Resend } = require('resend');
const { generateInvoicePdf } = require('./pdfService');

const { brandMark, withLogo } = require('./emailBrand');

const getResend = () => new Resend(process.env.RESEND_API_KEY);
// Every single send goes through here so the logo attachment is never missed
// Resend reports most failures (bad sender, invalid address, unverified domain)
// in the response instead of throwing, so log them here or they vanish.
// Demo-site addresses (@demo.area-connector.com, utils/demoSite) are
// dropped: they're not real inboxes, and bounces hurt the sender domain.
const { isDemoEmail } = require('../utils/demoSite');
const dropDemo = (to) => (Array.isArray(to) ? to.filter((t) => !isDemoEmail(t)) : (isDemoEmail(to) ? null : to));
const sendEmail = async (payload) => {
  const to = dropDemo(payload.to);
  if (!to || (Array.isArray(to) && !to.length)) return { skipped: true, demo: true };
  payload = { ...payload, to };
  const res = await getResend().emails.send(withLogo(payload));
  if (res?.error) console.error(`[email] "${payload.subject}" to ${payload.to} failed:`, res.error.message || res.error);
  return res;
};
const FROM      = () => process.env.RESEND_FROM || 'Orizu <noreply@area-connector.com>';

// ── Visitor pass ─────────────────────────────────────────────────────────────
const sendVisitorPass = async ({ to, visitorName, hostName, code, expectedDate, estateName, place }) => {
  if (!process.env.RESEND_API_KEY) return { skipped: true };

  const dateStr = new Date(expectedDate).toLocaleDateString('en-NG', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
  });

  await sendEmail({
    from: FROM(),
    to,
    subject: `Your Visitor Pass — ${estateName}`,
    html: `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>*{box-sizing:border-box;margin:0;padding:0}</style></head>
<body style="background:#F0F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;margin:0;padding:0;">

<div style="width:100%;max-width:100%;margin:0;">

  <!-- Logo bar -->
  <div style="text-align:center;padding:20px 16px 0;margin-bottom:24px;">
    ${brandMark()}
  </div>

  <!-- Card -->
  <div style="background:#fff;border-radius:0;overflow:hidden;box-shadow:none;">

    <!-- Header stripe -->
    <div style="background:linear-gradient(135deg,#10B981,#059669);padding:28px 32px;">
      <p style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:rgba(255,255,255,0.75);margin-bottom:6px;">${estateName}</p>
      <h1 style="font-size:22px;font-weight:800;color:#fff;letter-spacing:-0.02em;">Visitor Pass</h1>
    </div>

    <!-- Body -->
    <div style="padding:32px;">
      <p style="font-size:15px;color:#374151;line-height:1.6;margin-bottom:24px;">
        Hi <strong>${visitorName}</strong>,<br>
        <strong>${hostName}</strong> has invited you to visit on <strong>${dateStr}</strong>.
        Present the code below at the security gate.
      </p>

      <!-- Code block -->
      <div style="background:#F0FDF9;border:2px solid #A7F3D0;border-radius:12px;padding:28px;text-align:center;margin-bottom:24px;">
        <p style="font-size:11px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:#059669;margin-bottom:10px;">Access Code</p>
        <p style="font-family:'Courier New',Courier,monospace;font-size:40px;font-weight:800;color:#047857;letter-spacing:0.3em;">${code}</p>
      </div>
${place?.directionsUrl ? `
      <div style="border:1px solid #E5E7EB;border-radius:12px;padding:16px 18px;margin-bottom:20px;">
        <p style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#6B7280;margin:0 0 4px;">Where you're going</p>
        <p style="font-size:15px;font-weight:700;color:#111827;margin:0 0 10px;">${place.name}</p>
        <a href="${place.directionsUrl}" style="display:inline-block;background:#059669;color:#fff;text-decoration:none;font-size:13px;font-weight:700;padding:9px 16px;border-radius:8px;">Get directions on Google Maps</a>
      </div>` : ''}

      <p style="font-size:13px;color:#6B7280;line-height:1.6;">
        Valid for 24 hours after your expected arrival date. If you have any issues, contact your host directly.
      </p>
    </div>
  </div>

  <!-- Every pass reaches someone outside the site: invite them to get it too (tagged for Visitor insights) -->
  <div style="margin-top:20px;padding:14px 18px;border-radius:12px;background:#ECFDF5;text-align:center;font-size:13px;color:#065F46;line-height:1.5;">
    Want visitor passes like this where you live or work?<br>
    <a href="https://area-connector.com/?utm_source=visitor-pass&amp;utm_medium=email" style="color:#059669;font-weight:700;">Get AreaConnector for your site &rarr;</a>
  </div>
  <p style="text-align:center;font-size:12px;color:#9CA3AF;margin-top:14px;">Powered by Area Connector Technologies &nbsp;&middot;&nbsp; RC 9607864</p>
</div>
</body></html>`,
  });

  return { sent: true };
};

// ── Resident invite ───────────────────────────────────────────────────────────
const sendInviteEmail = async ({ to, name, estateName, loginUrl, tempPassword }) => {
  if (!process.env.RESEND_API_KEY) return { skipped: true };

  await sendEmail({
    from: FROM(),
    to,
    subject: `You're invited to ${estateName} — your login details`,
    html: `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>*{box-sizing:border-box;margin:0;padding:0}</style></head>
<body style="background:#F0F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;margin:0;padding:0;">

<div style="width:100%;max-width:100%;margin:0;">

  <!-- Logo bar -->
  <div style="text-align:center;padding:20px 16px 0;margin-bottom:24px;">
    ${brandMark()}
  </div>

  <!-- Card -->
  <div style="background:#fff;border-radius:0;overflow:hidden;box-shadow:none;">

    <!-- Header stripe -->
    <div style="background:linear-gradient(135deg,#10B981,#059669);padding:28px 32px;">
      <p style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:rgba(255,255,255,0.75);margin-bottom:6px;">${estateName}</p>
      <h1 style="font-size:22px;font-weight:800;color:#fff;letter-spacing:-0.02em;">Welcome to AreaMates</h1>
    </div>

    <!-- Body -->
    <div style="padding:32px;">
      <p style="font-size:15px;color:#374151;line-height:1.6;margin-bottom:28px;">
        Hi <strong>${name}</strong>, your estate manager has added you to <strong>${estateName}</strong>.
        Use the credentials below to sign in.
      </p>

      <!-- Credentials -->
      <div style="background:#F9FAFB;border:1px solid #E5E7EB;border-radius:12px;padding:24px;margin-bottom:28px;">
        <p style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#9CA3AF;margin-bottom:16px;">Your Login Credentials</p>

        <div style="margin-bottom:16px;">
          <p style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.08em;color:#9CA3AF;margin-bottom:4px;">Email</p>
          <p style="font-size:15px;font-weight:600;color:#111827;">${to}</p>
        </div>

        <div style="border-top:1px solid #E5E7EB;padding-top:16px;">
          <p style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.08em;color:#9CA3AF;margin-bottom:8px;">Temporary Password</p>
          <p style="font-family:'Courier New',Courier,monospace;font-size:22px;font-weight:800;letter-spacing:0.1em;color:#047857;background:#F0FDF9;border:1px solid #A7F3D0;border-radius:8px;padding:10px 14px;display:inline-block;">${tempPassword}</p>
        </div>
      </div>

      <!-- CTA -->
      <div style="text-align:center;margin-bottom:24px;">
        <a href="${loginUrl}"
          style="display:inline-block;background:linear-gradient(135deg,#10B981,#059669);color:#fff;font-weight:700;font-size:15px;text-decoration:none;padding:14px 40px;border-radius:10px;letter-spacing:-0.01em;">
          Sign In to AreaMates →
        </a>
      </div>

      <!-- Security tip -->
      <div style="background:#FFFBEB;border:1px solid #FDE68A;border-radius:10px;padding:14px 16px;">
        <p style="font-size:13px;color:#92400E;line-height:1.5;">
          <strong>Security tip:</strong> Change your password after your first login. Keep your credentials private.
        </p>
      </div>
    </div>
  </div>

  <p style="text-align:center;font-size:12px;color:#9CA3AF;margin-top:20px;">
    If you didn't expect this email, you can safely ignore it. &nbsp;·&nbsp; Powered by Area Connector Technologies · RC 9607864
  </p>
</div>
</body></html>`,
  });

  return { sent: true };
};

// ── Estate manager team invite ────────────────────────────────────────────────
const sendTeamInviteEmail = async ({ to, name, estateName, inviterName, permissions = [], loginUrl, tempPassword }) => {
  if (!process.env.RESEND_API_KEY) return { skipped: true };
  const estate  = escapeHtml(estateName || 'your estate');
  const inviter = escapeHtml(inviterName || 'Your manager');
  const areas   = permissions.map(p => `
          <tr><td width="22" valign="top" style="padding:0 0 8px;color:#10B981;font-weight:800;">&check;</td>
              <td style="padding:0 0 8px;font-size:14px;color:#0F172A;">${escapeHtml(p)}</td></tr>`).join('');

  const { error } = await sendEmail({
    from: FROM(),
    to,
    subject: `${inviterName || 'Your estate manager'} added you to the ${estateName || 'estate'} team on AreaConnector`,
    html: `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="background:#F0F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;margin:0;padding:0;">
<div style="width:100%;max-width:100%;margin:0;">
  <div style="text-align:center;padding:20px 16px 0;margin-bottom:24px;">${brandMark()}</div>
  <div style="background:#fff;">
    <div style="background:linear-gradient(135deg,#10B981,#059669);padding:28px 32px;">
      <p style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:rgba(255,255,255,0.75);margin:0 0 6px;">${estate} &middot; Management team</p>
      <h1 style="font-size:22px;font-weight:800;color:#fff;letter-spacing:-0.02em;margin:0;">You've joined the team</h1>
    </div>
    <div style="padding:32px;">
      <p style="font-size:15px;color:#374151;line-height:1.6;margin:0 0 22px;">
        Hi <strong>${escapeHtml(name || 'there')}</strong>, ${inviter} has added you to the management team for <strong>${estate}</strong> on AreaConnector.
      </p>

      <p style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#9CA3AF;margin:0 0 10px;">You can manage</p>
      <table cellpadding="0" cellspacing="0" style="margin:0 0 26px;">${areas}</table>

      <div style="background:#F9FAFB;border:1px solid #E5E7EB;border-radius:12px;padding:24px;margin-bottom:28px;">
        <p style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#9CA3AF;margin:0 0 16px;">Your login</p>
        <p style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.08em;color:#9CA3AF;margin:0 0 4px;">Email</p>
        <p style="font-size:15px;font-weight:600;color:#111827;margin:0 0 16px;">${escapeHtml(to)}</p>
        <div style="border-top:1px solid #E5E7EB;padding-top:16px;">
          <p style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.08em;color:#9CA3AF;margin:0 0 8px;">Temporary password</p>
          <p style="font-family:'Courier New',Courier,monospace;font-size:22px;font-weight:800;letter-spacing:0.08em;color:#047857;background:#F0FDF9;border:1px solid #A7F3D0;border-radius:8px;padding:10px 14px;display:inline-block;margin:0;">${escapeHtml(tempPassword)}</p>
        </div>
      </div>

      <div style="text-align:center;margin-bottom:24px;">
        <a href="${loginUrl}" style="display:inline-block;background:linear-gradient(135deg,#10B981,#059669);color:#fff;font-weight:700;font-size:15px;text-decoration:none;padding:14px 40px;border-radius:10px;">Sign in to AreaConnector &rarr;</a>
      </div>
      <div style="background:#FFFBEB;border:1px solid #FDE68A;border-radius:10px;padding:14px 16px;">
        <p style="font-size:13px;color:#92400E;line-height:1.5;margin:0;">You'll be asked to set your own password the first time you sign in. Keep your login private.</p>
      </div>
    </div>
  </div>
  <p style="text-align:center;font-size:12px;color:#9CA3AF;margin-top:20px;">
    Not expecting this? You can ignore this email. &nbsp;&middot;&nbsp; Powered by Area Connector Technologies &middot; RC 9607864
  </p>
</div>
</body></html>`,
  });
  if (error) throw Object.assign(new Error(error.message), { name: error.name, statusCode: error.statusCode });
  return { sent: true };
};

// ── Household invite (a resident adds a family member) ───────────────────────
const sendHouseholdInviteEmail = async ({ to, name, estateName, headName, relationship, unitLabel, permissions = [], loginUrl, tempPassword }) => {
  if (!process.env.RESEND_API_KEY) return { skipped: true };
  const estate = escapeHtml(estateName || 'your estate');
  const head   = escapeHtml(headName || 'A member');
  const basics = ['Announcements', 'Security alerts & personal safety', 'Your own profile'];
  const row = (label, on) => `
          <tr><td width="22" valign="top" style="padding:0 0 8px;color:${on ? '#6366F1' : '#CBD5E1'};font-weight:800;">${on ? '&check;' : '&ndash;'}</td>
              <td style="padding:0 0 8px;font-size:14px;color:${on ? '#0F172A' : '#94A3B8'};">${escapeHtml(label)}</td></tr>`;
  const rows = basics.map(b => row(b, true)).join('') + permissions.map(p => row(p, true)).join('');

  const { error } = await sendEmail({
    from: FROM(),
    to,
    subject: `${headName || 'Your household'} added you to your home at ${estateName || 'the estate'} on AreaMates`,
    html: `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="background:#F0F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;margin:0;padding:0;">
<div style="width:100%;max-width:100%;margin:0;">
  <div style="text-align:center;padding:20px 16px 0;margin-bottom:24px;">${brandMark()}</div>
  <div style="background:#fff;">
    <div style="background:linear-gradient(135deg,#6366F1,#4F46E5);padding:28px 32px;">
      <p style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:rgba(255,255,255,0.75);margin:0 0 6px;">${estate}${unitLabel ? ` &middot; ${escapeHtml(unitLabel)}` : ''}</p>
      <h1 style="font-size:22px;font-weight:800;color:#fff;letter-spacing:-0.02em;margin:0;">Welcome to the household</h1>
    </div>
    <div style="padding:32px;">
      <p style="font-size:15px;color:#374151;line-height:1.6;margin:0 0 22px;">
        Hi <strong>${escapeHtml(name || 'there')}</strong>, ${head} has added you${relationship ? ` as their <strong>${escapeHtml(relationship.toLowerCase())}</strong>` : ''} to your account at <strong>${estate}</strong> on AreaMates, the app for your site.
      </p>

      <p style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#9CA3AF;margin:0 0 10px;">What you can use</p>
      <table cellpadding="0" cellspacing="0" style="margin:0 0 26px;">${rows}</table>

      <div style="background:#F9FAFB;border:1px solid #E5E7EB;border-radius:12px;padding:24px;margin-bottom:28px;">
        <p style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#9CA3AF;margin:0 0 16px;">Your login</p>
        <p style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.08em;color:#9CA3AF;margin:0 0 4px;">Email</p>
        <p style="font-size:15px;font-weight:600;color:#111827;margin:0 0 16px;">${escapeHtml(to)}</p>
        <div style="border-top:1px solid #E5E7EB;padding-top:16px;">
          <p style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.08em;color:#9CA3AF;margin:0 0 8px;">Temporary password</p>
          <p style="font-family:'Courier New',Courier,monospace;font-size:22px;font-weight:800;letter-spacing:0.08em;color:#4338CA;background:#EEF2FF;border:1px solid #C7D2FE;border-radius:8px;padding:10px 14px;display:inline-block;margin:0;">${escapeHtml(tempPassword)}</p>
        </div>
      </div>

      <div style="text-align:center;margin-bottom:24px;">
        <a href="${loginUrl}" style="display:inline-block;background:linear-gradient(135deg,#6366F1,#4F46E5);color:#fff;font-weight:700;font-size:15px;text-decoration:none;padding:14px 40px;border-radius:10px;">Sign in to AreaMates &rarr;</a>
      </div>
      <div style="background:#FFFBEB;border:1px solid #FDE68A;border-radius:10px;padding:14px 16px;">
        <p style="font-size:13px;color:#92400E;line-height:1.5;margin:0;">You'll set your own password the first time you sign in. ${head} can change what you have access to at any time.</p>
      </div>
    </div>
  </div>
  <p style="text-align:center;font-size:12px;color:#9CA3AF;margin-top:20px;">
    Not expecting this? You can ignore this email. &nbsp;&middot;&nbsp; Powered by Area Connector Technologies &middot; RC 9607864
  </p>
</div>
</body></html>`,
  });
  if (error) throw Object.assign(new Error(error.message), { name: error.name, statusCode: error.statusCode });
  return { sent: true };
};

// ── Manager notification email ────────────────────────────────────────────────
const TYPE_META = {
  payment_received: { label: 'Payment Received',  color: '#10B981', icon: '💰' },
  new_resident:     { label: 'New member',       color: '#6366F1', icon: '👤' },
  visitor_checkin:  { label: 'Visitor Check-In',   color: '#0EA5E9', icon: '🚪' },
  visitor_checkout: { label: 'Visitor Check-Out',  color: '#F59E0B', icon: '🚪' },
  new_alert:        { label: 'Security Alert',     color: '#EF4444', icon: '🚨' },
  dues_dispute:     { label: 'Dues Dispute',       color: '#D97706', icon: '⚖️' },
  visitor_approval: { label: 'Visitor Pass Needs Approval', color: '#6366F1', icon: '🪪' },
};

const sendManagerNotificationEmail = async ({ to, managerName, estateName, type, title, body }) => {
  if (!process.env.RESEND_API_KEY) return { skipped: true };

  const meta = TYPE_META[type] || { label: title, color: '#10B981', icon: '🔔' };

  await sendEmail({
    from: FROM(),
    to,
    subject: `[${estateName}] ${meta.label}: ${title}`,
    html: `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>*{box-sizing:border-box;margin:0;padding:0}</style></head>
<body style="background:#F0F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;margin:0;padding:0;">

<div style="width:100%;max-width:100%;margin:0;">

  <div style="text-align:center;padding:20px 16px 0;margin-bottom:24px;">
    ${brandMark()}
  </div>

  <div style="background:#fff;border-radius:0;overflow:hidden;box-shadow:none;">

    <div style="background:linear-gradient(135deg,${meta.color},${meta.color}cc);padding:28px 32px;">
      <p style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:rgba(255,255,255,0.75);margin-bottom:6px;">${estateName}</p>
      <h1 style="font-size:22px;font-weight:800;color:#fff;letter-spacing:-0.02em;">${meta.icon} ${meta.label}</h1>
    </div>

    <div style="padding:32px;">
      <p style="font-size:15px;color:#374151;line-height:1.6;margin-bottom:24px;">
        Hi <strong>${managerName || 'Manager'}</strong>,
      </p>

      <div style="background:#F9FAFB;border-left:4px solid ${meta.color};border-radius:0 10px 10px 0;padding:16px 20px;margin-bottom:24px;">
        <p style="font-size:13px;font-weight:700;color:#111827;margin-bottom:4px;">${title}</p>
        <p style="font-size:14px;color:#374151;line-height:1.6;">${body}</p>
      </div>

      <p style="font-size:13px;color:#6B7280;line-height:1.6;">
        Log in to your estate dashboard to view full details.
      </p>
    </div>
  </div>

  <p style="text-align:center;font-size:12px;color:#9CA3AF;margin-top:20px;">Powered by Area Connector Technologies &nbsp;&middot;&nbsp; RC 9607864</p>
</div>
</body></html>`,
  });

  return { sent: true };
};

// ── Shared invoice HTML builder ───────────────────────────────────────────────
const fmtNGN = (n) => `&#8358;${Number(n || 0).toLocaleString('en-NG', { minimumFractionDigits: 2 })}`;
const fmtDate = (d) => d ? new Date(d).toLocaleDateString('en-NG', { day: '2-digit', month: 'short', year: 'numeric' }) : '&mdash;';

// Estate manager web app — links in manager-facing emails (upgrade, dashboard)
const FRONTEND_URL = process.env.ESTATE_MANAGER_URL || 'https://manager.area-connector.com';
const RESIDENTS_APP_URL = process.env.RESIDENTS_URL || 'https://areamates.area-connector.com';
const DEFAULT_HERO  = `${FRONTEND_URL}/estate-hero.jpeg`;

const METHOD_LABELS = {
  cash: 'Cash', bank_transfer: 'Bank Transfer',
  paystack: 'Paystack (Online)', manual: 'Manual Entry',
};
const FREQ_LABELS = {
  one_time: 'One-time', monthly: 'Monthly', quarterly: 'Quarterly', annual: 'Annual',
};

const generateInvoiceHtml = (inv) => {
  const isReceipt  = inv.status === 'paid';
  const statusColor = { paid: '#059669', pending: '#D97706', overdue: '#DC2626', waived: '#6B7280' }[inv.status] || '#D97706';
  const statusBg    = { paid: '#D1FAE5', pending: '#FEF3C7', overdue: '#FEE2E2', waived: '#F3F4F6' }[inv.status] || '#FEF3C7';
  const statusLabel = (inv.status || 'PENDING').toUpperCase();
  const HERO_IMG    = (inv.estate?.logoUrl && inv.estate.logoUrl.startsWith('http')) ? inv.estate.logoUrl : DEFAULT_HERO;

  const itemsHtml = inv.items.map((item, i) => `
    <tr style="background:${i % 2 === 0 ? '#F8FAFC' : '#fff'};">
      <td style="padding:12px 14px;font-size:13px;color:#0F172A;">
        <strong>${item.description}</strong>
        ${item.detail ? `<br><span style="font-size:11px;color:#94A3B8;">${item.detail}</span>` : ''}
      </td>
      <td style="padding:12px 14px;font-size:12px;color:#64748B;text-align:right;">${FREQ_LABELS[item.frequency] || '&mdash;'}</td>
      <td style="padding:12px 14px;font-size:13px;text-align:right;color:#0F172A;">${item.quantity}</td>
      <td style="padding:12px 14px;font-size:13px;text-align:right;color:#0F172A;">${fmtNGN(item.unitPrice)}</td>
      <td style="padding:12px 14px;font-size:13px;text-align:right;color:#64748B;">${item.vat}%</td>
      <td style="padding:12px 14px;font-size:13px;text-align:right;color:#0F172A;font-weight:700;">${fmtNGN(item.total)}</td>
    </tr>`).join('');

  const metaRows = [
    ['Invoice No:', `<strong>${inv.invoiceNumber}</strong>`],
    ['Date Issued:', fmtDate(inv.date)],
    ['Due Date:', fmtDate(inv.dueDate)],
    inv.paidAt     ? ['Date Paid:',       fmtDate(inv.paidAt)]                          : null,
    inv.method     ? ['Payment Method:',  METHOD_LABELS[inv.method] || inv.method]      : null,
    inv.recordedBy ? ['Recorded By:',     inv.recordedBy]                               : null,
  ].filter(Boolean).map(([label, val]) =>
    `<tr><td style="padding:4px 0;color:#94A3B8;font-size:12px;font-weight:600;padding-right:12px;white-space:nowrap;">${label}</td>
         <td style="padding:4px 0;font-size:12px;color:#0F172A;">${val}</td></tr>`
  ).join('');

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>*{box-sizing:border-box;margin:0;padding:0;}</style></head>
<body style="background:#F0F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;margin:0;padding:0;">
<div style="width:100%;max-width:100%;margin:0;">

  <!-- Logo bar -->
  <div style="text-align:center;padding:20px 16px 0;margin-bottom:20px;">
    ${brandMark()}
  </div>

  <!-- Invoice card -->
  <div style="background:#fff;border-radius:0;overflow:hidden;box-shadow:none;">

    <!-- Header: two columns -->
    <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
      <tr>
        <!-- Left: estate brand -->
        <td style="background:#0F172A;padding:24px;width:50%;vertical-align:top;">
          <div style="font-size:18px;font-weight:800;color:#fff;letter-spacing:-0.02em;">${inv.estate.name}</div>
          <div style="font-size:10px;color:#94A3B8;letter-spacing:0.06em;text-transform:uppercase;margin-top:2px;">Smart site management</div>
          <div style="margin-top:14px;font-size:11px;color:#94A3B8;line-height:1.7;">${inv.estate.address || ''}</div>
          <div style="font-size:11px;color:#64748B;margin-top:4px;">Code: <span style="color:#10B981;font-weight:700;">${inv.estate.estateCode}</span></div>
        </td>
        <!-- Right: hero image via background-image (email-safe, no position:absolute) -->
        <td width="50%" style="padding:0;background-color:#1E3A5F;background-image:url(${HERO_IMG});background-size:cover;background-position:center;background-repeat:no-repeat;" valign="top">
          <!--[if gte mso 9]><v:rect xmlns:v="urn:schemas-microsoft-com:vml" fill="true" stroke="false" style="width:260px;height:130px;"><v:fill type="frame" src="${HERO_IMG}" color="#1E3A5F"/><v:textbox inset="0,0,0,0"><![endif]-->
          <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;min-height:130px;">
            <tr>
              <td style="padding:20px;height:130px;background:linear-gradient(135deg,rgba(15,23,42,0.82) 0%,rgba(15,23,42,0.28) 100%);" valign="top">
                <div style="font-size:24px;font-weight:900;color:#fff;letter-spacing:-0.03em;">${isReceipt ? 'RECEIPT' : 'INVOICE'}</div>
                <div style="font-size:11px;color:rgba(255,255,255,0.65);margin-top:3px;">${isReceipt ? 'Payment Confirmation' : 'Payment Request'}</div>
                <div style="display:inline-block;margin-top:10px;background:${statusBg};color:${statusColor};font-size:11px;font-weight:800;padding:3px 10px;border-radius:20px;letter-spacing:0.04em;">${statusLabel}</div>
              </td>
            </tr>
          </table>
          <!--[if gte mso 9]></v:textbox></v:rect><![endif]-->
        </td>
      </tr>
    </table>

    <!-- Bill To + Invoice Meta -->
    <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border-bottom:2px solid #E2E8F0;">
      <tr>
        <td style="padding:18px 20px;width:50%;vertical-align:top;border-right:1px solid #E2E8F0;">
          <div style="font-size:9px;font-weight:800;color:#94A3B8;letter-spacing:0.1em;text-transform:uppercase;margin-bottom:8px;">Bill To</div>
          <div style="font-size:15px;font-weight:700;color:#0F172A;">${inv.resident.name}</div>
          ${inv.resident.unit !== 'N/A' ? `<div style="font-size:12px;color:#64748B;margin-top:3px;">Unit: ${inv.resident.unit}</div>` : ''}
          <div style="font-size:12px;color:#64748B;">${inv.estate.name}</div>
          ${inv.resident.email ? `<div style="font-size:11px;color:#94A3B8;margin-top:4px;">${inv.resident.email}</div>` : ''}
          ${inv.resident.phone ? `<div style="font-size:11px;color:#94A3B8;">${inv.resident.phone}</div>` : ''}
        </td>
        <td style="padding:18px 20px;width:50%;vertical-align:top;">
          <table cellpadding="0" cellspacing="0" style="width:100%;">${metaRows}</table>
        </td>
      </tr>
    </table>

    <!-- Line items -->
    <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
      <thead>
        <tr style="background:#0F172A;">
          ${['Description','Freq.','Qty','Unit Price','VAT %','Amount'].map((h,i) =>
            `<th style="padding:10px 14px;color:#fff;font-size:11px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;text-align:${i===0?'left':'right'};">${h}</th>`
          ).join('')}
        </tr>
      </thead>
      <tbody>${itemsHtml}</tbody>
    </table>

    <!-- Summary -->
    <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;padding:16px;">
      <tr>
        <td style="padding:16px 20px;">
          ${inv.notes ? `<div style="background:#F8FAFC;border-left:3px solid #10B981;border-radius:0 8px 8px 0;padding:10px 14px;font-size:12px;color:#64748B;">${inv.notes}</div>` : ''}
        </td>
        <td style="padding:16px 20px;width:240px;vertical-align:top;">
          <table width="100%" cellpadding="0" cellspacing="0">
            <tr><td style="font-size:13px;color:#64748B;padding:4px 0;">Subtotal</td><td style="font-size:13px;color:#0F172A;text-align:right;padding:4px 0;">${fmtNGN(inv.subtotal)}</td></tr>
            <tr><td style="font-size:13px;color:#64748B;padding:4px 0;">VAT (0%)</td><td style="font-size:13px;color:#0F172A;text-align:right;padding:4px 0;">${fmtNGN(0)}</td></tr>
            <tr style="border-top:2px solid #0F172A;">
              <td style="font-size:15px;font-weight:800;color:#0F172A;padding:10px 0 4px;">TOTAL</td>
              <td style="font-size:15px;font-weight:800;color:#10B981;text-align:right;padding:10px 0 4px;">${fmtNGN(inv.total)}</td>
            </tr>
          </table>
        </td>
      </tr>
    </table>

    <!-- Footer -->
    <div style="background:#F8FAFC;border-top:1px solid #E2E8F0;padding:14px 20px;display:flex;justify-content:space-between;">
      <span style="font-size:11px;color:#94A3B8;">Powered by <strong style="color:#10B981;">Area Connector Technologies</strong> &nbsp;·&nbsp; RC 9607864</span>
      <span style="font-size:11px;color:#CBD5E1;">${inv.invoiceNumber}</span>
    </div>
  </div>

  <p style="text-align:center;font-size:12px;color:#9CA3AF;margin-top:20px;">Powered by Area Connector Technologies &nbsp;&middot;&nbsp; RC 9607864</p>
</div>
</body></html>`;
};

// ── Payment receipt email (to resident) ──────────────────────────────────────
const sendPaymentReceiptEmail = async ({ to, residentName, estateName, inv }) => {
  if (!process.env.RESEND_API_KEY) return { skipped: true };

  const subject = inv.status === 'paid'
    ? `Payment Receipt — ${inv.invoiceNumber} | ${estateName}`
    : `Payment Invoice — ${inv.invoiceNumber} | ${estateName}`;

  const pdfBuffer = await generateInvoicePdf(inv);

  await sendEmail({
    from: FROM(),
    to,
    subject,
    html: `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="background:#F0F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;margin:0;padding:0;">
<div style="width:100%;max-width:100%;margin:0;">
  <div style="text-align:center;padding:20px 16px 0;margin-bottom:16px;">
    ${brandMark()}
  </div>
  <div style="background:#D1FAE5;border:1px solid #A7F3D0;border-radius:10px;padding:14px 20px;font-size:14px;color:#065F46;line-height:1.6;">
    Hi <strong>${residentName}</strong>, ${inv.status === 'paid'
      ? `your payment of <strong>NGN ${Number(inv.total || 0).toLocaleString('en-NG', { minimumFractionDigits: 2 })}</strong> to <strong>${estateName}</strong> has been confirmed.`
      : `please find your invoice of <strong>NGN ${Number(inv.total || 0).toLocaleString('en-NG', { minimumFractionDigits: 2 })}</strong> from <strong>${estateName}</strong> attached.`}
    Your ${inv.status === 'paid' ? 'receipt' : 'invoice'} is attached as a PDF.
  </div>
  <p style="text-align:center;font-size:12px;color:#9CA3AF;margin-top:20px;">Powered by Area Connector Technologies &nbsp;&middot;&nbsp; RC 9607864</p>
</div>
</body></html>`,
    attachments: [
      {
        filename: `${inv.invoiceNumber}.pdf`,
        content: pdfBuffer.toString('base64'),
      },
    ],
  });

  return { sent: true };
};

// ── Subscription expiry reminder email (to manager) ──────────────────────────
const sendSubscriptionReminderEmail = async ({ to, managerName, estateName, daysLeft, sub }) => {
  if (!process.env.RESEND_API_KEY) return { skipped: true };

  const isUrgent  = daysLeft <= 3;
  const isTrial   = sub.status === 'trial';
  const planName  = sub.planId?.name || 'Current Plan';
  const expiryDate = isTrial ? sub.trialEndsAt : sub.nextBillingDate;
  const color     = isUrgent ? '#DC2626' : '#D97706';
  const bg        = isUrgent ? '#FEE2E2' : '#FEF3C7';

  const fmtNGNSub = (n) => n != null ? `&#8358;${Number(n).toLocaleString('en-NG', { minimumFractionDigits: 2 })}` : '&mdash;';

  const subInvoiceHtml = `
    <div style="background:#fff;border-radius:0;overflow:hidden;box-shadow:none;margin-top:20px;">
      <div style="background:#0F172A;padding:20px 24px;">
        <div style="font-size:10px;color:#94A3B8;letter-spacing:0.1em;text-transform:uppercase;margin-bottom:4px;">${estateName}</div>
        <div style="font-size:20px;font-weight:800;color:#fff;">Subscription Summary</div>
      </div>
      <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
        ${[
          ['Plan',           planName],
          ['Status',         (sub.status || '').toUpperCase()],
          ['Billing Cycle',  sub.cycle === 'annual' ? 'Annual' : 'Monthly'],
          ['Expiry Date',    fmtDate(expiryDate)],
          ['Days Remaining', `<strong style="color:${color};">${daysLeft} day${daysLeft === 1 ? '' : 's'}</strong>`],
          sub.planId?.price != null ? ['Amount Due', fmtNGNSub(sub.planId.price)] : null,
        ].filter(Boolean).map(([label, val], i) => `
          <tr style="background:${i%2===0?'#F8FAFC':'#fff'};">
            <td style="padding:12px 20px;font-size:13px;color:#94A3B8;font-weight:600;width:40%;">${label}</td>
            <td style="padding:12px 20px;font-size:13px;color:#0F172A;">${val}</td>
          </tr>`).join('')}
      </table>
      <div style="background:#F8FAFC;border-top:1px solid #E2E8F0;padding:14px 20px;">
        <span style="font-size:11px;color:#94A3B8;">Powered by <strong style="color:#10B981;">Area Connector Technologies</strong> &nbsp;&middot;&nbsp; RC 9607864</span>
      </div>
    </div>`;

  await sendEmail({
    from: FROM(),
    to,
    subject: `${isUrgent ? '🚨 URGENT:' : '⚠️'} Your ${isTrial ? 'trial' : 'subscription'} expires in ${daysLeft} day${daysLeft === 1 ? '' : 's'} — ${estateName}`,
    html: `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="background:#F0F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;margin:0;padding:0;">
<div style="width:100%;max-width:100%;margin:0;">

  <div style="text-align:center;padding:20px 16px 0;margin-bottom:20px;">
    ${brandMark()}
  </div>

  <div style="background:#fff;border-radius:0;overflow:hidden;box-shadow:none;">
    <div style="background:linear-gradient(135deg,${color},${color}cc);padding:28px 32px;">
      <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:rgba(255,255,255,0.75);margin-bottom:6px;">${estateName}</div>
      <h1 style="font-size:22px;font-weight:800;color:#fff;letter-spacing:-0.02em;">
        ${isUrgent ? '🚨' : '⚠️'} ${isTrial ? 'Trial' : 'Subscription'} Expiring Soon
      </h1>
    </div>
    <div style="padding:32px;">
      <p style="font-size:15px;color:#374151;line-height:1.7;margin-bottom:20px;">
        Hi <strong>${managerName || 'Manager'}</strong>,<br><br>
        Your <strong>${planName}</strong> ${isTrial ? 'trial' : 'subscription'} for <strong>${estateName}</strong> expires in
        <strong style="color:${color};">${daysLeft} day${daysLeft === 1 ? '' : 's'}</strong>
        on <strong>${fmtDate(expiryDate)}</strong>.
      </p>
      <div style="background:${bg};border:1px solid ${color}40;border-radius:10px;padding:16px 20px;margin-bottom:24px;">
        <p style="font-size:13px;color:${color};font-weight:600;line-height:1.6;">
          ${isUrgent
            ? 'If your subscription expires, your site’s features will be suspended and your members will lose access.'
            : 'Renew now to ensure uninterrupted access for you and your members.'}
        </p>
      </div>
      <div style="text-align:center;margin-bottom:28px;">
        <a href="${FRONTEND_URL}/upgrade"
          style="display:inline-block;background:linear-gradient(135deg,#10B981,#059669);color:#fff;font-weight:700;font-size:15px;text-decoration:none;padding:14px 40px;border-radius:10px;">
          Renew Now &rarr;
        </a>
      </div>
      ${subInvoiceHtml}
    </div>
  </div>

  <p style="text-align:center;font-size:12px;color:#9CA3AF;margin-top:20px;">
    Powered by Area Connector Technologies · RC 9607864
  </p>
</div>
</body></html>`,
  });

  return { sent: true };
};

// ── Pitch / intro email (to prospects) ───────────────────────────────────────
// ── Live announcement blast (estate manager just went on air) ─────────────
// Fired from dj.start when kind === 'announcement'. The subject + hero are
// deliberately loud so this stands out from routine notification mail.
const sendLiveAnnouncementEmail = async ({
  to, name, estateName, hostName, title, message, joinUrl,
}) => {
  if (!process.env.RESEND_API_KEY || !to) return { skipped: true };
  const safeName = (name || 'Neighbour').split(' ')[0];
  const safeMsg  = message || title || 'Something important for everyone — tap to listen.';
  const url      = joinUrl || `${RESIDENTS_APP_URL}/announcements`;

  await sendEmail({
    from: FROM(),
    to,
    subject: `🚨 LIVE NOW: ${hostName} is broadcasting to ${estateName} — tap to listen`,
    html: `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="background:#0F172A;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;margin:0;padding:0;">
<div style="width:100%;max-width:100%;margin:0;">
  <div style="text-align:center;padding:20px 16px 0;margin-bottom:16px;">
    ${brandMark({ dark: true })}
  </div>

  <div style="background:#fff;border-radius:0;overflow:hidden;box-shadow:none;border:3px solid #DC2626;">
    <!-- Siren header -->
    <div style="background:linear-gradient(135deg,#7F1D1D 0%,#B91C1C 55%,#DC2626 100%);padding:36px 32px;text-align:center;position:relative;">
      <div style="display:inline-block;background:rgba(255,255,255,0.14);border:1px solid rgba(255,255,255,0.3);padding:5px 14px;border-radius:999px;margin-bottom:14px;">
        <span style="font-size:10px;font-weight:800;letter-spacing:0.2em;color:#FEE2E2;text-transform:uppercase;">
          🔴 LIVE &middot; ${estateName}
        </span>
      </div>
      <div style="font-size:48px;line-height:1;margin-bottom:8px;">📢</div>
      <h1 style="font-size:26px;font-weight:900;color:#fff;letter-spacing:-0.02em;line-height:1.15;margin:0 0 6px;">
        ${hostName} is on air right now
      </h1>
      <div style="font-size:13px;color:#FECACA;line-height:1.5;">
        An estate-wide announcement is broadcasting <strong>live</strong>. Join before it ends.
      </div>
    </div>

    <!-- Message preview -->
    <div style="padding:28px 32px 10px;">
      <p style="font-size:15px;color:#374151;line-height:1.65;margin:0 0 16px;">
        Hi <strong>${safeName}</strong>,<br><br>
        <strong>${hostName}</strong> is broadcasting a live announcement to <strong>${estateName}</strong> right now.
      </p>
      <div style="background:#FEF2F2;border-left:4px solid #DC2626;border-radius:0 10px 10px 0;padding:14px 18px;margin:0 0 24px;">
        <div style="font-size:11px;font-weight:800;color:#991B1B;letter-spacing:0.08em;text-transform:uppercase;margin-bottom:4px;">
          What it's about
        </div>
        <div style="font-size:14px;color:#1F2937;line-height:1.55;">
          ${safeMsg}
        </div>
      </div>
      <div style="text-align:center;margin:4px 0 10px;">
        <a href="${url}"
          style="display:inline-block;background:linear-gradient(135deg,#DC2626,#991B1B);color:#fff;font-weight:800;font-size:15px;text-decoration:none;padding:16px 36px;border-radius:12px;box-shadow:0 10px 24px rgba(220,38,38,0.4);letter-spacing:-0.01em;">
          🎧 Listen now &rarr;
        </a>
      </div>
      <p style="text-align:center;font-size:11px;color:#94A3B8;margin:0;padding:14px 16px 20px;">
        You can also open the AreaMates app and tap the red LIVE banner.
      </p>
    </div>

    <div style="background:#F8FAFC;border-top:1px solid #E2E8F0;padding:14px 24px;text-align:center;">
      <span style="font-size:11px;color:#64748B;">
        Live broadcast at ${estateName} &middot; AreaConnector Estate Management
      </span>
    </div>
  </div>

  <p style="text-align:center;font-size:12px;color:#94A3B8;margin-top:18px;">
    You received this because you're a resident at ${estateName}.<br>
    Powered by Area Connector Technologies &middot; RC 9607864
  </p>
</div>
</body></html>`,
  });
  return { sent: true };
};

// ── Password-reset review request (to estate manager) ────────────────────
const sendPasswordResetRequestEmail = async ({
  to, managerName, estateName, requesterName, requesterRole, requesterUnit, requesterEmail, reviewUrl,
}) => {
  if (!process.env.RESEND_API_KEY || !to) return { skipped: true };
  const unitLine = requesterUnit ? `<strong>${requesterUnit}</strong> · ` : '';
  const roleLabel = requesterRole === 'security' ? 'Security officer' : 'Member';
  await sendEmail({
    from: FROM(),
    to,
    subject: `🔐 Password reset request · ${requesterName} (${estateName})`,
    html: `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="background:#F0F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;margin:0;padding:0;">
<div style="width:100%;max-width:100%;margin:0;">
  <div style="text-align:center;padding:20px 16px 0;margin-bottom:16px;">
    ${brandMark()}
  </div>
  <div style="background:#fff;border-radius:0;overflow:hidden;box-shadow:none;">
    <div style="background:linear-gradient(135deg,#4F46E5,#6366F1);padding:28px 32px;color:#fff;">
      <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:rgba(255,255,255,0.85);margin-bottom:4px;">${estateName}</div>
      <h1 style="font-size:22px;font-weight:800;letter-spacing:-0.02em;margin:0;">🔐 Password reset request</h1>
    </div>
    <div style="padding:28px 32px;">
      <p style="font-size:15px;color:#374151;line-height:1.65;margin:0 0 18px;">
        Hi <strong>${managerName || 'Manager'}</strong>,<br><br>
        A ${roleLabel.toLowerCase()} at ${estateName} is asking you to approve a password reset for their account.
      </p>
      <div style="background:#EEF2FF;border:1px solid #C7D2FE;border-radius:12px;padding:14px 18px;margin-bottom:22px;">
        <div style="font-size:11px;font-weight:800;color:#4338CA;letter-spacing:0.08em;text-transform:uppercase;margin-bottom:6px;">Request details</div>
        <div style="font-size:14px;color:#1F2937;line-height:1.6;">
          ${unitLine}<strong>${requesterName}</strong><br>
          <span style="color:#64748B;">${requesterEmail} &middot; ${roleLabel}</span>
        </div>
      </div>
      <div style="text-align:center;margin:2px 0 8px;">
        <a href="${reviewUrl}"
          style="display:inline-block;background:linear-gradient(135deg,#10B981,#059669);color:#fff;font-weight:700;font-size:14px;text-decoration:none;padding:12px 28px;border-radius:12px;">
          Review in dashboard &rarr;
        </a>
      </div>
      <p style="font-size:12px;color:#64748B;line-height:1.6;margin-top:18px;">
        Approving will email the ${roleLabel.toLowerCase()} a temporary password. They'll be forced to change it on next sign-in.
      </p>
    </div>
    <div style="background:#F8FAFC;border-top:1px solid #E2E8F0;padding:12px 20px;">
      <span style="font-size:11px;color:#94A3B8;">Powered by <strong style="color:#10B981;">Area Connector Technologies</strong> &nbsp;&middot;&nbsp; RC 9607864</span>
    </div>
  </div>
</div>
</body></html>`,
  });
  return { sent: true };
};

// ── Auto-renewal receipt (recurring charge succeeded) ─────────────────────
const sendRenewalReceiptEmail = async ({
  to, managerName, estateName, plan, cycle, amount, reference, cardLast4, cardBrand, nextBillingDate, isNew = false,
}) => {
  if (!process.env.RESEND_API_KEY || !to) return { skipped: true };
  const planName = plan?.name || 'Current Plan';
  const amountFmt = fmtNGN(amount);
  const cycleLabel = cycle === 'annual' ? 'Annual' : 'Monthly';
  const cardLabel  = cardLast4 ? `${(cardBrand || 'Card').toUpperCase()} •••• ${cardLast4}` : 'card on file';

  await sendEmail({
    from: FROM(),
    to,
    subject: isNew ? `✅ Payment received — ${estateName} is now on ${planName}` : `✅ Payment received — ${estateName} ${planName} renewed`,
    html: `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="background:#F0F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;margin:0;padding:0;">
<div style="width:100%;max-width:100%;margin:0;">
  <div style="text-align:center;padding:20px 16px 0;margin-bottom:20px;">
    ${brandMark()}
  </div>
  <div style="background:#fff;border-radius:0;overflow:hidden;box-shadow:none;">
    <div style="background:linear-gradient(135deg,#10B981,#059669);padding:30px 32px;text-align:center;">
      <div style="font-size:40px;line-height:1;margin-bottom:6px;">✅</div>
      <h1 style="font-size:22px;font-weight:800;color:#fff;letter-spacing:-0.02em;margin:0;">Payment received &middot; ${planName} ${isNew ? 'activated' : 'renewed'}</h1>
    </div>
    <div style="padding:30px 32px;">
      <p style="font-size:15px;color:#374151;line-height:1.7;margin:0 0 20px;">
        Hi <strong>${managerName || 'there'}</strong>,<br><br>
        ${isNew
          ? `Thank you! Your <strong>${planName}</strong> subscription for <strong>${estateName}</strong> is now active.`
          : `We just renewed your <strong>${planName}</strong> subscription for <strong>${estateName}</strong>.
        Your access continues without interruption.`}
      </p>
      <div style="background:#fff;border:1px solid #E2E8F0;border-radius:14px;overflow:hidden;margin-bottom:20px;">
        <div style="background:#0F172A;padding:18px 22px;">
          <div style="font-size:10px;color:#94A3B8;letter-spacing:0.1em;text-transform:uppercase;margin-bottom:3px;">${isNew ? 'Payment receipt' : 'Renewal receipt'}</div>
          <div style="font-size:18px;font-weight:800;color:#fff;letter-spacing:-0.02em;">${amountFmt}</div>
        </div>
        <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
          ${[
            ['Reference',    reference],
            ['Plan',         `${planName} (${cycleLabel})`],
            ['Charged',      cardLabel],
            ['Amount',       amountFmt],
            ['Access until', fmtDate(nextBillingDate)],
          ].map(([l,v],i)=>`<tr style="background:${i%2===0?'#F8FAFC':'#fff'};"><td style="padding:11px 22px;font-size:12px;color:#94A3B8;font-weight:600;width:42%;">${l}</td><td style="padding:11px 22px;font-size:13px;color:#0F172A;">${v}</td></tr>`).join('')}
        </table>
      </div>
      <p style="font-size:13px;color:#64748B;line-height:1.6;">
        Reply to this email if anything looks off. Have a great month running ${estateName}!
      </p>
    </div>
  </div>
  <p style="text-align:center;font-size:12px;color:#9CA3AF;margin-top:20px;">Powered by Area Connector Technologies &middot; RC 9607864</p>
</div>
</body></html>`,
  });
  return { sent: true };
};

// ── Plan assigned by AreaConnector (admin) ───────────────────────────────
const sendPlanAssignedEmail = async ({ to, managerName, estateName, plan, cycle, status, trialEndsAt, nextBillingDate }) => {
  if (!process.env.RESEND_API_KEY || !to) return { skipped: true };
  const planName = plan?.name || 'your plan';
  const trial = status === 'trial';
  const rows = [
    ['Site',   estateName],
    ['Plan',   `${planName} (${cycle === 'annual' ? 'Annual' : 'Monthly'})`],
    ['Status', trial ? 'Free trial' : 'Active'],
    trial && trialEndsAt ? ['Trial ends', fmtDate(trialEndsAt)] : ['Next billing', fmtDate(nextBillingDate)],
  ];
  await sendEmail({
    from: FROM(),
    to,
    subject: trial ? `🎉 Your ${planName} trial for ${estateName} has started` : `🎉 ${estateName} is now on ${planName}`,
    html: `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="background:#F0F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;margin:0;padding:0;">
<div style="width:100%;max-width:100%;margin:0;">
  <div style="text-align:center;padding:20px 16px 0;margin-bottom:20px;">
    ${brandMark()}
  </div>
  <div style="background:#fff;border-radius:0;overflow:hidden;box-shadow:none;">
    <div style="background:linear-gradient(135deg,#10B981,#059669);padding:30px 32px;text-align:center;">
      <div style="font-size:40px;line-height:1;margin-bottom:6px;">🎉</div>
      <h1 style="font-size:22px;font-weight:800;color:#fff;letter-spacing:-0.02em;margin:0;">${trial ? `${planName} trial started` : `${planName} is active`}</h1>
    </div>
    <div style="padding:30px 32px;">
      <p style="font-size:15px;color:#374151;line-height:1.7;margin:0 0 20px;">
        Hi <strong>${managerName || 'there'}</strong>,<br><br>
        ${trial
          ? `<strong>${estateName}</strong> now has a free trial of <strong>${planName}</strong>. Every feature in the plan is unlocked for your team and everyone on site.`
          : `<strong>${estateName}</strong> is now on the <strong>${planName}</strong> plan. Every feature in the plan is unlocked for your team and everyone on site.`}
      </p>
      <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;border:1px solid #E2E8F0;border-radius:14px;overflow:hidden;margin-bottom:20px;">
        ${rows.map(([l, v], i) => `<tr style="background:${i % 2 === 0 ? '#F8FAFC' : '#fff'};"><td style="padding:11px 22px;font-size:12px;color:#94A3B8;font-weight:600;width:42%;">${l}</td><td style="padding:11px 22px;font-size:13px;color:#0F172A;">${v}</td></tr>`).join('')}
      </table>
      <p style="font-size:13px;color:#64748B;line-height:1.6;">Questions about your plan? Just reply to this email.</p>
    </div>
  </div>
  <p style="text-align:center;font-size:12px;color:#9CA3AF;margin-top:20px;">Powered by Area Connector Technologies &middot; RC 9607864</p>
</div>
</body></html>`,
  });
  return { sent: true };
};

// ── Subscription expired (renewal failed or no stored card) ───────────────
const sendSubscriptionExpiredEmail = async ({
  to, managerName, estateName, planName, amountDue, failureReason, hasAuth,
}) => {
  if (!process.env.RESEND_API_KEY || !to) return { skipped: true };
  const payUrl = `${FRONTEND_URL}/upgrade`;
  const reasonLine = hasAuth
    ? 'We tried to charge the card on file but the attempt failed'
    : 'There is no payment method on file, so we could not auto-renew';
  const detail = failureReason ? ` (${failureReason})` : '';

  await sendEmail({
    from: FROM(),
    to,
    subject: `🚨 Your ${estateName} subscription is paused — action needed`,
    html: `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="background:#F0F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;margin:0;padding:0;">
<div style="width:100%;max-width:100%;margin:0;">
  <div style="text-align:center;padding:20px 16px 0;margin-bottom:20px;">
    ${brandMark()}
  </div>
  <div style="background:#fff;border-radius:0;overflow:hidden;box-shadow:none;">
    <div style="background:linear-gradient(135deg,#DC2626,#B91C1C);padding:30px 32px;text-align:center;">
      <div style="font-size:40px;line-height:1;margin-bottom:6px;">🚨</div>
      <h1 style="font-size:22px;font-weight:800;color:#fff;letter-spacing:-0.02em;margin:0;">Access paused for ${estateName}</h1>
    </div>
    <div style="padding:30px 32px;">
      <p style="font-size:15px;color:#374151;line-height:1.7;margin:0 0 18px;">
        Hi <strong>${managerName || 'there'}</strong>,<br><br>
        Your <strong>${planName || 'subscription'}</strong> for <strong>${estateName}</strong> just reached its billing date.
        ${reasonLine}${detail}, so we've paused the account.
      </p>
      <div style="background:#FEE2E2;border:1px solid #FECACA;border-radius:12px;padding:14px 18px;margin-bottom:22px;">
        <div style="font-size:11px;font-weight:800;color:#991B1B;letter-spacing:0.08em;text-transform:uppercase;margin-bottom:4px;">What this means right now</div>
        <ul style="margin:0;padding-left:18px;font-size:13px;color:#7F1D1D;line-height:1.75;">
          <li>Your members can't log into AreaMates until the account is reactivated</li>
          <li>Visitor QR passes won't verify at the gate</li>
          <li>All your data is safe &mdash; nothing is deleted</li>
        </ul>
      </div>
      <div style="text-align:center;margin-bottom:22px;">
        <a href="${payUrl}"
          style="display:inline-block;background:linear-gradient(135deg,#10B981,#059669);color:#fff;font-weight:700;font-size:15px;text-decoration:none;padding:14px 36px;border-radius:12px;box-shadow:0 4px 14px rgba(16,185,129,0.35);">
          Reactivate &mdash; ${amountDue != null ? fmtNGN(amountDue) : 'pay now'} &rarr;
        </a>
      </div>
      <p style="font-size:13px;color:#64748B;line-height:1.6;">
        Takes under a minute. Reply to this email if you need help &mdash; we're happy to switch plans or arrange bank transfer.
      </p>
    </div>
  </div>
  <p style="text-align:center;font-size:12px;color:#9CA3AF;margin-top:20px;">Powered by Area Connector Technologies &middot; RC 9607864</p>
</div>
</body></html>`,
  });
  return { sent: true };
};

// ── Comp / promo gift email ───────────────────────────────────────────────
// Sent when a super admin grants an estate free access to a plan. The email
// welcomes the manager, explains the perk, and ships with an invoice-style
// breakdown that shows the normal price struck-through with a ₦0 total.
// A PDF receipt generated by the same shared pdfService is attached so
// the estate has an archived record of the gift.
const sendCompGiftEmail = async ({
  to,
  managerName,
  estateName,
  estateCode,
  estateAddress,
  estateLogoUrl,
  managerPhone,
  plan,
  cycle,
  reason,
  expiresAt,
  grantedByName,
}) => {
  if (!process.env.RESEND_API_KEY) return { skipped: true };
  if (!to) return { skipped: true, reason: 'no recipient' };

  const cycleLabel     = cycle === 'annual' ? 'year' : 'month';
  const normalAmount   = cycle === 'annual' ? Number(plan?.price?.annual || 0) : Number(plan?.price?.monthly || 0);
  const normalAmountFmt = normalAmount > 0 ? fmtNGN(normalAmount) : '&mdash;';
  const planName       = plan?.name || 'Premium';
  const expiryText     = expiresAt ? fmtDate(expiresAt) : 'Never expires';
  const expiryLabelHtml = expiresAt
    ? `Valid until <strong>${fmtDate(expiresAt)}</strong>`
    : `<strong>Open-ended &mdash; no end date</strong>`;
  const invoiceNo      = `COMP-${Date.now().toString(36).toUpperCase()}`;
  const issuedAt       = new Date();

  // ── Build inv object shaped like the existing receipt system ────────────
  // Two line items: the plan at its normal price, then an AreaConnector gift
  // credit that offsets it to zero. Shared pdfService renders a RECEIPT
  // (status 'paid') with a green PAID badge.
  const inv = {
    invoiceNumber: invoiceNo,
    date: issuedAt,
    dueDate: issuedAt,
    paidAt: issuedAt,
    status: 'paid',
    method: 'comp',
    recordedBy: grantedByName || 'AreaConnector team',
    estate: {
      name:       estateName,
      estateCode: estateCode || '—',
      address:    estateAddress || '',
      logoUrl:    estateLogoUrl || '',
    },
    resident: {
      name:  managerName || 'Manager',
      unit:  'N/A',
      email: to,
      phone: managerPhone || '',
    },
    items: [
      {
        description: `${planName} subscription`,
        detail:      `${cycle === 'annual' ? 'Annual' : 'Monthly'} access · all plan features included`,
        frequency:   cycle === 'annual' ? 'annual' : 'monthly',
        quantity:    1,
        unitPrice:   normalAmount,
        vat:         0,
        total:       normalAmount,
      },
      {
        description: 'AreaConnector gift credit',
        detail:      reason
          ? `Reason: ${reason}`
          : `Comp granted by ${grantedByName || 'AreaConnector team'}`,
        frequency:   'one_time',
        quantity:    1,
        unitPrice:   -normalAmount,
        vat:         0,
        total:       -normalAmount,
      },
    ],
    subtotal: 0,
    total:    0,
    notes: expiresAt
      ? `This is a complimentary gift from the AreaConnector team. Normal pricing of ${fmtNGN(normalAmount)}/${cycleLabel} resumes after ${fmtDate(expiresAt)}.`
      : `This is a complimentary gift from the AreaConnector team. Comp access stays active until an AreaConnector admin ends it.`,
  };

  // Generate the PDF. We don't let a PDF failure block the email — the
  // HTML body still carries the invoice-style breakdown inline.
  let pdfBuffer = null;
  try {
    pdfBuffer = await generateInvoicePdf(inv);
  } catch (e) {
    console.error('[sendCompGiftEmail] PDF generation failed', e.message);
  }

  const reasonHtml = reason ? `
    <div style="background:#FEF3C7;border:1px solid #FDE68A;border-radius:12px;padding:14px 18px;margin:0 0 24px;">
      <div style="font-size:11px;font-weight:800;color:#B45309;letter-spacing:0.08em;text-transform:uppercase;margin-bottom:4px;">Why you're getting this</div>
      <div style="font-size:13px;color:#78350F;line-height:1.6;">${reason}</div>
    </div>` : '';

  const invoiceHtml = `
    <div style="background:#fff;border:1px solid #E2E8F0;border-radius:16px;overflow:hidden;margin-top:24px;">
      <div style="background:#0F172A;padding:22px 26px;display:flex;align-items:center;justify-content:space-between;">
        <div>
          <div style="font-size:10px;color:#94A3B8;letter-spacing:0.1em;text-transform:uppercase;margin-bottom:4px;">Receipt &middot; ${estateName}</div>
          <div style="font-size:20px;font-weight:800;color:#fff;letter-spacing:-0.02em;">Gift Invoice</div>
        </div>
        <div style="text-align:right;">
          <div style="font-size:10px;color:#94A3B8;letter-spacing:0.1em;text-transform:uppercase;margin-bottom:4px;">Status</div>
          <div style="display:inline-block;background:#10B981;color:#fff;font-size:11px;font-weight:800;padding:4px 10px;border-radius:20px;letter-spacing:0.06em;">PAID &middot; ₦0</div>
        </div>
      </div>

      <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
        ${[
          ['Invoice #',   invoiceNo],
          ['Issued',      fmtDate(issuedAt)],
          ['Plan',        planName],
          ['Billing',     cycle === 'annual' ? 'Annual' : 'Monthly'],
          ['Access until', expiryText],
          grantedByName ? ['Granted by', `${grantedByName} &middot; AreaConnector team`] : null,
        ].filter(Boolean).map(([label, val], i) => `
          <tr style="background:${i%2===0?'#F8FAFC':'#fff'};">
            <td style="padding:11px 24px;font-size:12px;color:#94A3B8;font-weight:600;width:42%;">${label}</td>
            <td style="padding:11px 24px;font-size:13px;color:#0F172A;">${val}</td>
          </tr>`).join('')}
      </table>

      <div style="border-top:1px solid #E2E8F0;padding:20px 26px;background:#fff;">
        <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
          <tr>
            <td style="font-size:13px;color:#64748B;padding:4px 0;">${planName} &middot; ${cycle === 'annual' ? 'Annual' : 'Monthly'} subscription</td>
            <td align="right" style="font-size:13px;color:#64748B;padding:4px 0;"><span style="text-decoration:line-through;">${normalAmountFmt}</span></td>
          </tr>
          <tr>
            <td style="font-size:13px;color:#059669;padding:4px 0;font-weight:600;">AreaConnector gift credit</td>
            <td align="right" style="font-size:13px;color:#059669;padding:4px 0;font-weight:600;">&minus; ${normalAmountFmt}</td>
          </tr>
          <tr>
            <td colspan="2" style="padding:12px 0 6px;"><div style="border-top:1px dashed #CBD5E1;"></div></td>
          </tr>
          <tr>
            <td style="font-size:14px;color:#0F172A;font-weight:800;padding:4px 0;">Total due</td>
            <td align="right" style="font-size:22px;color:#10B981;font-weight:900;letter-spacing:-0.02em;padding:4px 0;">&#8358;0.00</td>
          </tr>
          <tr>
            <td colspan="2" style="font-size:11px;color:#94A3B8;padding:6px 0 0;">You will not be charged for this period. ${expiresAt ? `Normal pricing of ${normalAmountFmt}/${cycleLabel} resumes after ${fmtDate(expiresAt)}.` : 'This gift stays active until an AreaConnector admin ends it.'}</td>
          </tr>
        </table>
      </div>

      <div style="background:#F8FAFC;border-top:1px solid #E2E8F0;padding:14px 24px;">
        <span style="font-size:11px;color:#94A3B8;">Powered by <strong style="color:#10B981;">Area Connector Technologies</strong> &nbsp;&middot;&nbsp; RC 9607864</span>
      </div>
    </div>`;

  await sendEmail({
    from: FROM(),
    to,
    subject: `🎁 You've been gifted ${planName} access — ${estateName}`,
    attachments: pdfBuffer ? [{
      filename: `${invoiceNo}.pdf`,
      content: pdfBuffer.toString('base64'),
    }] : [],
    html: `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="background:#F0F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;margin:0;padding:0;">
<div style="width:100%;max-width:100%;margin:0;">

  <div style="text-align:center;padding:20px 16px 0;margin-bottom:20px;">
    ${brandMark()}
  </div>

  <div style="background:#fff;border-radius:0;overflow:hidden;box-shadow:none;">
    <div style="background:linear-gradient(135deg,#F59E0B 0%,#D97706 60%,#B45309 100%);padding:36px 32px;text-align:center;">
      <div style="font-size:52px;margin-bottom:6px;line-height:1;">🎁</div>
      <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:rgba(255,255,255,0.85);margin-bottom:8px;">A gift from AreaConnector</div>
      <h1 style="font-size:26px;font-weight:900;color:#fff;letter-spacing:-0.02em;line-height:1.2;margin:0;">
        ${estateName}, you've just unlocked<br>${planName} — on the house.
      </h1>
    </div>

    <div style="padding:32px;">
      <p style="font-size:15px;color:#374151;line-height:1.7;margin:0 0 20px;">
        Hi <strong>${managerName || 'there'}</strong>,<br><br>
        We're giving <strong>${estateName}</strong> full access to our
        <strong style="color:#D97706;">${planName}</strong> plan — every feature, no payment, no card required.
        ${expiresAt ? `This gift is valid until <strong>${fmtDate(expiresAt)}</strong>.` : `This gift stays active indefinitely.`}
      </p>

      ${reasonHtml}

      <div style="background:#F0FDF4;border:1px solid #BBF7D0;border-radius:12px;padding:16px 20px;margin-bottom:24px;">
        <div style="font-size:11px;font-weight:800;color:#065F46;letter-spacing:0.08em;text-transform:uppercase;margin-bottom:6px;">What you can do right now</div>
        <ul style="margin:0;padding-left:18px;font-size:13px;color:#065F46;line-height:1.75;">
          <li>Invite your people (residents, students, guests or staff) onto AreaMates</li>
          <li>Issue your first visitor QR passes in under 30 seconds</li>
          <li>Schedule your first dues cycle via Paystack &mdash; collection usually jumps 60% &rarr; 90% in month one</li>
          <li>Broadcast your first announcement with read receipts</li>
        </ul>
      </div>

      <div style="text-align:center;margin-bottom:12px;">
        <a href="${FRONTEND_URL}"
          style="display:inline-block;background:linear-gradient(135deg,#10B981,#059669);color:#fff;font-weight:700;font-size:15px;text-decoration:none;padding:14px 40px;border-radius:12px;box-shadow:0 4px 14px rgba(16,185,129,0.35);">
          Open your dashboard &rarr;
        </a>
      </div>
      <p style="text-align:center;font-size:12px;color:#94A3B8;margin:0 0 4px;">
        ${expiryLabelHtml}
      </p>

      ${pdfBuffer ? `
      <div style="margin-top:28px;background:#F8FAFC;border:1px dashed #CBD5E1;border-radius:10px;padding:12px 16px;display:flex;align-items:center;gap:10px;">
        <div style="font-size:18px;">📎</div>
        <div style="flex:1;">
          <div style="font-size:12px;font-weight:700;color:#0F172A;">Attached: ${invoiceNo}.pdf</div>
          <div style="font-size:11px;color:#64748B;margin-top:1px;">Keep this PDF receipt for your records.</div>
        </div>
      </div>` : ''}

      ${invoiceHtml}

      <p style="font-size:13px;color:#64748B;line-height:1.7;margin-top:28px;">
        Questions, feedback, or want to switch plans later?
        Just reply to this email &mdash; a real human will respond within a few hours.<br><br>
        Welcome aboard,<br>
        <strong style="color:#0F172A;">The AreaConnector team</strong>
      </p>
    </div>
  </div>

  <p style="text-align:center;font-size:12px;color:#9CA3AF;margin-top:20px;">
    Powered by Area Connector Technologies &middot; RC 9607864<br>
    This is a courtesy gift from our team. You will not be charged for ${planName} ${expiresAt ? `until ${fmtDate(expiresAt)}` : 'while this comp is active'}.
  </p>
</div>
</body></html>`,
  });

  return { sent: true };
};

// Inline images for the pitch email (CID attachments — no hosting needed).
// areamates-phone.gif is a recording of the landing page hero iPhone (the
// estate pitch); sector-<type>.gif are recordings of the landing SectorPhone
// for each other kind of site (ads.html?phone=sector-<type>), so a school
// sees the school app, a hospital the hospital app.
const PITCH_ASSET_DIR = require('path').join(__dirname, '../assets/email');
const pitchAssets = {};
const PHONE_GIF = (sector) => (sector && sector !== 'estate' && require('fs').existsSync(require('path').join(PITCH_ASSET_DIR, `sector-${sector}.gif`)) ? `sector-${sector}.gif` : 'areamates-phone.gif');
const getPitchAssets = (sector = 'estate') => {
  const gif = PHONE_GIF(sector);
  if (!pitchAssets[gif]) {
    const fs = require('fs');
    const file = (filename, contentId) => ({
      filename, contentId,
      content: fs.readFileSync(require('path').join(PITCH_ASSET_DIR, filename)),
    });
    pitchAssets[gif] = [
      file('logo.png', 'ac-logo'),
      file(gif, 'ac-phone'),
      file('michael.png', 'ac-michael'),
    ];
  }
  return pitchAssets[gif];
};
// The images are hosted on the landing site (landing/public/email, same
// files as assets/email) instead of attached: a 1.4 MB attachment made every
// pitch look like a heavy promo to spam filters (Michael, 22 Dec 2026).
const EMAIL_IMG = process.env.EMAIL_IMG_BASE || 'https://area-connector.com/email';
const img = { logo: `${EMAIL_IMG}/logo.png`, michael: `${EMAIL_IMG}/michael.png`, phone: (sector) => `${EMAIL_IMG}/${PHONE_GIF(sector)}` };
// The sector recordings are a tall full phone; the estate one is cropped.
const phoneWidth = (sector, estateWidth) => (PHONE_GIF(sector) === 'areamates-phone.gif' ? estateWidth : 260);

// preview: true returns the message ({ subject, html, attachments… }) without
// sending it, for admin → AI team's email previews.
// ── What the pitch says, per kind of site ────────────────────────────────
// Michael (22 Dec 2026): Tunde must never send the estate pitch to a school,
// hotel, hospital, university or factory. Each prospect's `sector` picks its
// own story, pains, apps wording and price line; only the look is shared.
const PITCH_SECTORS = {
  estate: {
    subject: (o) => `A calmer evening at ${o}`,
    preheader: 'Visitor passes, dues and notices — quietly handled. One question inside, one tap to answer.',
    headline: 'Your whole estate, quietly taken care of.',
    intro: (org, where) => `We help estates like ${org}${where} run the gate, dues and resident updates from one place &mdash; so evenings are a little calmer for everyone.`,
    dayTitle: 'An ordinary evening, handled',
    timeline: [
      ['6:28 PM', 'indigo', 'Ada creates a visitor pass', 'Tunde gets a 6-digit code by SMS.'],
      ['6:31 PM', 'green', 'Gate 2 verifies the code', 'The guard checks it in seconds — no phone calls, no paper log.'],
      ['6:31 PM', '#0EA5E9', 'Ada gets a ping', '“Tunde Adeyemi has arrived.”'],
      ['9:04 PM', '#F59E0B', 'Service charge paid', 'Receipt sent automatically. The manager sees it on the dashboard.'],
    ],
    pains: [
      ['🚪', 'Gate & visitor access', 'Who’s coming in — and did anyone check?'],
      ['💳', 'Levies & service charges', 'Chasing payments on WhatsApp'],
      ['📣', 'Keeping everyone informed', 'Notices nobody reads'],
      ['🛡️', 'Security response', 'Getting help fast when something happens'],
    ],
    manager: 'Residents, payments, payouts and reports in one dashboard.',
    members: 'Residents and their households invite visitors, pay dues and get notices.',
    member: 'resident',
  },
  school: {
    subject: (o) => `Safer pick-ups at ${o}`,
    preheader: 'Pick-ups, visitors, fees and parent notices — handled from one place.',
    headline: 'Every school day, safer at the gate.',
    intro: (org, where) => `We help schools like ${org}${where} run pick-ups, visitors, fees and parent updates from one place &mdash; so the gate and the school office are a lot calmer.`,
    dayTitle: 'An ordinary school day, handled',
    timeline: [
      ['7:40 AM', 'indigo', 'A parent creates a pick-up pass', 'The named guardian gets a 6-digit code by SMS.'],
      ['2:05 PM', 'green', 'The gate verifies the code', 'Security confirms who is collecting which child — no guesswork.'],
      ['2:06 PM', '#0EA5E9', 'The parent gets a ping', '“Mrs Okafor has collected Chidera.”'],
      ['6:15 PM', '#F59E0B', 'School fees paid', 'Receipt sent automatically. The bursar sees it on the dashboard.'],
    ],
    pains: [
      ['🚸', 'Pick-ups & the gate', 'Who is collecting which child?'],
      ['💳', 'School fees', 'Chasing parents on WhatsApp'],
      ['📣', 'Parent communication', 'Circulars nobody reads'],
      ['🛡️', 'Emergencies', 'Reaching parents and staff fast'],
    ],
    manager: 'Students, parents, fees and reports in one dashboard.',
    members: 'Parents create pick-up passes, pay fees and get school notices.',
    member: 'parent',
  },
  university: {
    subject: (o) => `Calmer gates and halls at ${o}`,
    preheader: 'Campus gates, hostel visiting hours and student notices — handled from one place.',
    headline: 'Your campus gates and halls, quietly handled.',
    intro: (org, where) => `We help universities like ${org}${where} run the campus gates, hostel visiting and student notices from one place &mdash; so security, porters and wardens all see the same picture.`,
    dayTitle: 'An ordinary day on campus, handled',
    timeline: [
      ['4:10 PM', 'indigo', 'A student registers a visitor', 'The guest gets a 6-digit code by SMS.'],
      ['4:32 PM', 'green', 'The main gate verifies the code', 'Security checks ID in seconds and sends the guest to the right hall, with directions.'],
      ['4:40 PM', '#0EA5E9', 'The student gets a ping', '“Your visitor is at the porter’s lodge, Hall 3.”'],
      ['9:00 PM', '#F59E0B', 'Visiting hours close', 'Late passes stop automatically; the warden sees who is still in.'],
    ],
    pains: [
      ['🚪', 'Campus gates', 'Who is on campus right now?'],
      ['🏠', 'Hostel visiting hours', 'Enforcing them by hand'],
      ['📣', 'Student notices', 'Notices nobody reads'],
      ['🛡️', 'Security response', 'Getting help fast across a big campus'],
    ],
    manager: 'Students, halls, gates and reports in one dashboard.',
    members: 'Students and staff invite visitors and get campus notices.',
    member: 'student',
  },
  hotel: {
    subject: (o) => `Smoother arrivals at ${o}`,
    preheader: 'Guest visitors, deliveries and staff shifts — handled from one place.',
    headline: 'Smoother arrivals, a safer property.',
    intro: (org, where) => `We help hotels like ${org}${where} handle guest visitors, deliveries and staff shifts from one place &mdash; so the front desk and the gate stay in step.`,
    dayTitle: 'An ordinary stay, handled',
    timeline: [
      ['3:00 PM', 'indigo', 'A guest checks in', 'Their room is linked to the app until check-out.'],
      ['7:15 PM', 'green', 'The guest invites a visitor', 'The visitor gets a 6-digit code by SMS.'],
      ['7:42 PM', '#0EA5E9', 'The gate verifies the code', 'Security checks it in seconds — nobody phones the front desk.'],
      ['Check-out', '#F59E0B', 'Access ends on its own', 'The room is freed and any open visitor passes are cancelled.'],
    ],
    pains: [
      ['🛎️', 'Guest visitors', 'Who is going up to which room?'],
      ['🚚', 'Deliveries & vehicles', 'Logging everything at the gate'],
      ['🗓️', 'Staff shifts', 'Who is on duty right now?'],
      ['🛡️', 'Security response', 'Getting help fast when something happens'],
    ],
    manager: 'Rooms, guests, staff and the gate log in one dashboard.',
    members: 'Guests invite visitors and get updates during their stay.',
    member: 'guest',
  },
  hospital: {
    subject: (o) => `Calmer visiting hours at ${o}`,
    preheader: 'Visiting hours, the gate and staff on duty — handled from one place, free for hospitals.',
    headline: 'Calmer wards, a safer hospital.',
    intro: (org, where) => `We help hospitals like ${org}${where} manage visiting hours, patient visitors and the gate from one place &mdash; so nurses can focus on patients, not the door.`,
    dayTitle: 'An ordinary visiting day, handled',
    timeline: [
      ['3:50 PM', 'indigo', 'A family books a visit', 'The visitor gets a 6-digit code for the patient’s ward.'],
      ['4:25 PM', 'green', 'The gate verifies the code', 'Security checks visiting hours and the per-patient limit in seconds.'],
      ['4:26 PM', '#0EA5E9', 'The ward is told', '“A visitor for bed 12 is on the way.”'],
      ['8:00 PM', '#F59E0B', 'Visiting hours end', 'New passes stop automatically; the gate log shows who is still in.'],
    ],
    pains: [
      ['🏥', 'Visiting hours', 'Too many visitors at the bedside'],
      ['🚑', 'Gate & vehicles', 'Ambulances, deliveries and visitors at one gate'],
      ['🗓️', 'Staff on duty', 'Who is on shift right now?'],
      ['🛡️', 'Emergency response', 'Getting the right staff there fast'],
    ],
    manager: 'Wards, visitors, staff and the gate log in one dashboard.',
    members: 'Patients’ families book visits; staff see who is coming.',
    member: 'family member',
  },
  industrial: {
    subject: (o) => `Gate and contractor control at ${o}`,
    preheader: 'Contractors, inductions, deliveries and shifts — accounted for from one place.',
    headline: 'Every gate, contractor and shift, accounted for.',
    intro: (org, where) => `We help sites like ${org}${where} control contractor and supplier access, safety inductions, deliveries and shifts from one place &mdash; so you always know who is on site.`,
    dayTitle: 'An ordinary shift, handled',
    timeline: [
      ['6:45 AM', 'indigo', 'A supervisor books a contractor', 'The contractor gets a 6-digit code by SMS.'],
      ['7:02 AM', 'green', 'The gate verifies the code', 'The safety induction is accepted before entry — no paper forms.'],
      ['7:30 AM', '#0EA5E9', 'A supplier truck is logged', 'Vehicle and delivery recorded at the gate.'],
      ['2:00 PM', '#F59E0B', 'Shift change', 'Gate staff see who is on duty; roll call is one tap.'],
    ],
    pains: [
      ['🦺', 'Contractor access', 'Who is on site — and inducted?'],
      ['🚚', 'Deliveries & vehicles', 'Paper gate logs'],
      ['🧑‍🏭', 'Shifts & roll call', 'Accounting for everyone in an emergency'],
      ['🛡️', 'Incident response', 'Getting the right people there fast'],
    ],
    manager: 'Staff, contractors, the gate log and reports in one dashboard.',
    members: 'Staff and supervisors invite contractors and visitors and get site alerts.',
    member: 'staff member',
  },
};

// The offer and price lines, from the live sector pricing (admin Plans page).
async function pitchPrice(sector) {
  const naira = (n) => `&#8358;${Math.round(n).toLocaleString('en-NG')}`;
  const trial = 'If you’d like to try it, <strong>the first month is free</strong> &mdash; every feature, no card, nothing to cancel.';
  let S = null;
  try { S = await require('../utils/sectorPricing').sectors(); } catch { /* fall back to the defaults below */ }
  const s = S?.[sector];
  if (sector === 'estate') return { offer: trial, price: `After that, plans start at ${naira(20000)}/month.` };
  if (sector === 'school') {
    const t = s?.tiers || [];
    const free = t.find((x) => !x.monthly), next = t.find((x) => x.monthly);
    return free
      ? { offer: `For schools with up to ${(free.maxSize || 300).toLocaleString('en-NG')} students, <strong>AreaConnector is free</strong> &mdash; no card, nothing to cancel. Bigger schools get the first month free.`, price: next ? `Above that, plans start at ${naira(next.monthly)}/month.` : '' }
      : { offer: trial, price: next ? `After that, plans start at ${naira(next.monthly)}/month.` : '' };
  }
  if (sector === 'hospital') {
    const paid = (s?.tiers || []).find((x) => x.monthly);
    return paid
      ? { offer: trial, price: `After that, ${naira(paid.monthly)}/month.` }
      : { offer: '<strong>AreaConnector is free for hospitals</strong> &mdash; any number of beds, the full feature set, no card.', price: 'No catch: hospitals don’t pay.' };
  }
  if (sector === 'university') return { offer: trial, price: `After that, ${naira(s?.perUnitYear ?? 1500)} per student a year (minimum ${naira(s?.minYear ?? 3_000_000)} a year).` };
  if (sector === 'hotel') return { offer: trial, price: `After that, ${naira(s?.perUnitMonth ?? 1500)} per room a month (minimum ${naira(s?.minMonth ?? 50_000)}).` };
  if (sector === 'industrial') return { offer: trial, price: `After that, from ${naira(s?.tiers?.[0]?.monthly ?? 500_000)}/month per site.` };
  return { offer: trial, price: '' };
}

// A prospect's kind of site: older leads have only `type` (school, hotel…)
// with sector left at its 'estate' default, so the type wins when it names one.
const prospectSector = (p) => {
  const { normType } = require('../utils/siteTypes');
  return normType(p?.type) === p?.type ? p.type : normType(p?.sector);
};

const sendPitchEmail = async ({ to, name, title, company, city, sector: rawSector, preview = false }) => {
  if (!process.env.RESEND_API_KEY && !preview) return { skipped: true };

  const REPLY_TO  = 'michael@area-connector.com';
  const REGISTER  = 'https://manager.area-connector.com/register';
  const firstName = escapeHtml((name || '').trim().split(' ')[0] || 'there');
  const org       = escapeHtml(company || 'your site');
  const where     = city ? ` in ${escapeHtml(city)}` : '';
  const about     = company ? ` (${company})` : '';
  const sector    = require('../utils/siteTypes').normType(rawSector);
  const P         = PITCH_SECTORS[sector];
  const price     = await pitchPrice(sector);

  // Tap-to-reply: each option opens a pre-written reply, so answering takes one tap
  const reply = (subject, body) =>
    `mailto:${REPLY_TO}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

  const C = { ink: '#0F172A', body: '#475569', muted: '#94A3B8', line: '#E2E8F0', soft: '#F8FAFC', green: '#10B981', greenDark: '#059669', indigo: '#6366F1' };

  // An ordinary day for this kind of site
  const timeline = P.timeline.map(([time, dot, head, text]) => [time, C[dot] || dot, head, text]).map(([time, dot, head, text], i, arr) => `
        <tr>
          <td width="64" valign="top" style="padding:0 0 ${i === arr.length - 1 ? 0 : 18}px;font-size:12px;font-weight:600;color:${C.muted};white-space:nowrap;">${time}</td>
          <td width="22" valign="top" style="padding:3px 0 0;">
            <div style="width:10px;height:10px;border-radius:50%;background:${dot};"></div>
          </td>
          <td valign="top" style="padding:0 0 ${i === arr.length - 1 ? 0 : 18}px;">
            <div style="font-size:15px;font-weight:600;color:${C.ink};">${head}</div>
            <div style="font-size:14px;line-height:1.55;color:${C.body};margin-top:2px;">${text}</div>
          </td>
        </tr>`).join('');

  const pains = P.pains.map(([icon, label, hint]) => `
        <td class="stack" width="50%" valign="top" style="padding:0 4px 8px;">
          <a href="${reply(`Re: ${label}${about}`, `Hi Michael,\n\nThe one that costs us the most time is: ${label}.\n\n`)}"
             style="display:block;text-decoration:none;background:#FFFFFF;border:1px solid ${C.line};border-radius:12px;padding:13px 14px;">
            <table width="100%" cellpadding="0" cellspacing="0"><tr>
              <td width="32" style="font-size:19px;vertical-align:middle;">${icon}</td>
              <td style="vertical-align:middle;">
                <div style="font-size:15px;font-weight:600;color:${C.ink};">${label}</div>
                <div style="font-size:13px;color:${C.muted};margin-top:1px;">${hint}</div>
              </td>
              <td width="44" style="vertical-align:middle;text-align:right;font-size:12px;font-weight:600;color:${C.greenDark};white-space:nowrap;">Tap &rsaquo;</td>
            </tr></table>
          </a>
        </td>`);
  const painGrid = `<tr>${pains[0]}${pains[1]}</tr><tr>${pains[2]}${pains[3]}</tr>`;

  const apps = [
    ['Manager portal', C.green,  P.manager],
    ['AreaMates',      C.indigo, P.members],
    ['Guard',          '#F59E0B','Verify a visitor’s code at the gate in seconds.'],
  ].map(([t, color, d]) => `
          <td class="stack" width="33%" valign="top" style="padding:0 20px 18px 0;">
            <div style="height:3px;width:28px;border-radius:2px;background:${color};margin-bottom:10px;"></div>
            <div style="font-size:14px;font-weight:700;color:${C.ink};">${t}</div>
            <div style="font-size:13px;line-height:1.5;color:${C.body};margin-top:3px;">${d}</div>
          </td>`).join('');

  const message = {
    from: FROM(),
    reply_to: REPLY_TO,
    to,
    subject: P.subject(company || 'your site'),
    html: `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light">
<title>AreaConnector</title>
<style>
  @media only screen and (max-width:640px) {
    .stack { display:block !important; width:100% !important; padding-left:0 !important; padding-right:0 !important; }
    .phone-col { padding:28px 0 0 !important; }
    .hero-h1 { font-size:26px !important; }
  }
</style></head>
<body style="margin:0;padding:0;background:#FFFFFF;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;color:${C.ink};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${P.preheader}</div>
<table width="100%" cellpadding="0" cellspacing="0" style="background:#FFFFFF;"><tr><td align="left" style="padding:28px 32px 36px;text-align:left;">
<table width="100%" cellpadding="0" cellspacing="0" style="width:100%;"><tr><td align="left">

  <!-- Logo -->
  <table cellpadding="0" cellspacing="0" style="margin:0 0 32px;"><tr>
    <td style="vertical-align:middle;padding-right:10px;"><img src="${img.logo}" width="36" height="36" alt="AreaConnector" style="display:block;border:0;border-radius:9px;"></td>
    <td style="vertical-align:middle;font-size:18px;font-weight:800;letter-spacing:-0.02em;color:${C.ink};">Area<span style="color:${C.green};">Connector</span></td>
  </tr></table>

  <!-- Hero: story on the left, live phone beside it -->
  <table width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 38px;"><tr>
    <td class="stack" valign="top" style="padding:0 32px 0 0;">
      <div style="font-size:12px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:${C.green};margin:0 0 10px;">For ${org}</div>
      <h1 class="hero-h1" style="margin:0 0 16px;font-size:32px;line-height:1.15;font-weight:800;letter-spacing:-0.03em;color:${C.ink};">
        ${P.headline}
      </h1>
      <p style="margin:0 0 14px;font-size:16px;line-height:1.7;color:${C.body};">Hi ${firstName},</p>
      <p style="margin:0 0 28px;font-size:16px;line-height:1.7;color:${C.body};">
        I’m Michael, founder of AreaConnector. ${P.intro(org, where)}
      </p>

      <!-- A day, step by step -->
      <h2 style="margin:0 0 16px;font-size:19px;font-weight:700;letter-spacing:-0.01em;color:${C.ink};">${P.dayTitle}</h2>
      <table cellpadding="0" cellspacing="0">${timeline}
      </table>
    </td>
    <td class="stack phone-col" width="320" valign="top" style="width:320px;padding:0;">
      <a href="https://area-connector.com" style="display:inline-block;text-decoration:none;">
        <img src="${img.phone(sector)}" width="${phoneWidth(sector, 320)}" alt="AreaMates app for ${org}: visitor passes updating live as guests arrive" style="display:block;border:0;width:${phoneWidth(sector, 320)}px;max-width:100%;height:auto;">
      </a>
      <div style="font-size:12px;color:${C.muted};margin-top:6px;">Live on a ${P.member}’s phone &middot; AreaMates</div>
    </td>
  </tr></table>

  <!-- Interactive question -->
  <div style="background:${C.soft};border:1px solid ${C.line};border-radius:16px;padding:22px 18px 12px;margin:0 0 38px;">
    <div style="font-size:18px;font-weight:700;letter-spacing:-0.01em;color:${C.ink};margin:0 4px;">What takes up most of your week?</div>
    <div style="font-size:13px;color:${C.muted};margin:4px 4px 14px;">Tap one &mdash; it opens a ready-made reply. I read every one myself.</div>
    <table width="100%" cellpadding="0" cellspacing="0">${painGrid}
    </table>
  </div>

  <!-- Three apps -->
  <h2 style="margin:0 0 16px;font-size:19px;font-weight:700;letter-spacing:-0.01em;color:${C.ink};">Three apps, one platform</h2>
  <table width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 38px;"><tr>${apps}
  </tr></table>

  <!-- Offer + CTAs -->
  <p style="margin:0 0 6px;font-size:16px;line-height:1.7;color:${C.body};">
    ${price.offer.replace(/<strong>/g, `<strong style="color:${C.ink};">`)}
    Setup takes about ten minutes, and I’m happy to do it with you.
  </p>
  <p style="margin:0 0 22px;font-size:13px;color:${C.muted};">${price.price}</p>
  <table cellpadding="0" cellspacing="0" style="margin:0 0 36px;"><tr>
    <td style="padding:0 10px 10px 0;">
      <a href="${REGISTER}" style="display:inline-block;background:${C.green};color:#FFFFFF;font-size:15px;font-weight:700;text-decoration:none;padding:13px 22px;border-radius:999px;">${sector === 'hospital' || (sector === 'school' && /free<\/strong>/.test(price.offer)) ? 'Start free' : 'Start my free month'} &rarr;</a>
    </td>
    <td style="padding:0 0 10px;">
      <a href="https://area-connector.com/contact#book-demo" style="display:inline-block;background:#FFFFFF;color:${C.greenDark};font-size:15px;font-weight:700;text-decoration:none;padding:12px 20px;border-radius:999px;border:1px solid #A7F3D0;">Book a 15-min walkthrough</a>
    </td>
  </tr></table>

  <!-- Sign-off -->
  <table cellpadding="0" cellspacing="0" style="border-top:1px solid ${C.line};padding-top:22px;width:100%;"><tr>
    <td width="68" valign="top" style="padding-top:22px;"><img src="${img.michael}" width="56" height="56" alt="Michael Orizu" style="display:block;border:0;border-radius:50%;"></td>
    <td valign="top" style="padding-top:22px;">
      <div style="font-size:15px;line-height:1.6;color:${C.body};">No pressure either way &mdash; thanks for reading.</div>
      <div style="font-size:15px;font-weight:700;color:${C.ink};margin-top:6px;">Michael Orizu</div>
      <div style="font-size:13px;color:${C.muted};">Founder, AreaConnector &middot; <a href="mailto:${REPLY_TO}" style="color:${C.greenDark};text-decoration:none;">${REPLY_TO}</a></div>
    </td>
  </tr></table>

  <!-- Quiet opt-out -->
  <p style="margin:30px 0 0;font-size:12px;line-height:1.8;color:${C.muted};">
    Not the right time? <a href="${reply(`Not right now${about}`, 'Hi Michael,\n\nNot right now, thanks.\n')}" style="color:${C.body};">Let me know</a>
    and I won’t follow up. &middot; <a href="${reply(`Unsubscribe${about}`, 'Please remove me from AreaConnector emails.')}" style="color:${C.muted};">Unsubscribe</a><br>
    Area Connector Technologies &middot; RC 9607864 &middot; Lagos, Nigeria
  </p>

</td></tr></table>
</td></tr></table>
</body></html>`,
  };
  if (preview) return message;
  const { error } = await sendEmail(message);
  // Resend reports failures in the response rather than throwing
  if (error) throw Object.assign(new Error(error.message), { name: error.name, statusCode: error.statusCode });

  return { sent: true };
};

// ── Tunde's written emails in the pitch template ─────────────────────────
// Follow-ups and agreed emails to prospects: the AI-written message for this
// person, in the same look as the pitch (logo, the live AreaMates phone GIF,
// the two buttons, Michael's photo and sign-off, the quiet opt-out).
// preview: true returns the message without sending it.
const sendTemplatedEmail = async ({ to, name, company, subject, text, sector: rawSector, preview = false }) => {
  const sector = require('../utils/siteTypes').normType(rawSector);
  if (!process.env.RESEND_API_KEY && !preview) return { skipped: true };
  const REPLY_TO = 'michael@area-connector.com';
  const REGISTER = 'https://manager.area-connector.com/register';
  const C = { ink: '#0F172A', body: '#475569', muted: '#94A3B8', line: '#E2E8F0', green: '#10B981', greenDark: '#059669' };
  const org = escapeHtml(company || 'your site');
  const about = company ? ` (${company})` : '';
  const reply = (subj, body) => `mailto:${REPLY_TO}?subject=${encodeURIComponent(subj)}&body=${encodeURIComponent(body)}`;
  const paras = String(text || '').trim().split(/\n{2,}/).map((p) =>
    `<p style="margin:0 0 14px;font-size:16px;line-height:1.7;color:${C.body};">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('');
  const message = {
    from: FROM(), reply_to: REPLY_TO, to, subject,
    html: `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light">
<title>AreaConnector</title>
<style>@media only screen and (max-width:640px){.stack{display:block !important;width:100% !important;padding-left:0 !important;padding-right:0 !important;}.phone-col{padding:24px 0 0 !important;}}</style></head>
<body style="margin:0;padding:0;background:#FFFFFF;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;color:${C.ink};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(String(text || '').replace(/\s+/g, ' ').slice(0, 120))}</div>
<table width="100%" cellpadding="0" cellspacing="0" style="background:#FFFFFF;"><tr><td align="left" style="padding:28px 32px 36px;text-align:left;">
  <table cellpadding="0" cellspacing="0" style="margin:0 0 28px;"><tr>
    <td style="vertical-align:middle;padding-right:10px;"><img src="${img.logo}" width="36" height="36" alt="AreaConnector" style="display:block;border:0;border-radius:9px;"></td>
    <td style="vertical-align:middle;font-size:18px;font-weight:800;letter-spacing:-0.02em;color:${C.ink};">Area<span style="color:${C.green};">Connector</span></td>
  </tr></table>
  <table width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 26px;"><tr>
    <td class="stack" valign="top" style="padding:0 32px 0 0;">
      <div style="font-size:12px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:${C.green};margin:0 0 12px;">For ${org}</div>
      ${paras}
    </td>
    <td class="stack phone-col" width="300" valign="top" style="width:300px;padding:0;">
      <a href="https://area-connector.com" style="display:inline-block;text-decoration:none;">
        <img src="${img.phone(sector)}" width="${phoneWidth(sector, 300)}" alt="AreaMates app: visitor passes updating live as guests arrive" style="display:block;border:0;width:${phoneWidth(sector, 300)}px;max-width:100%;height:auto;">
      </a>
      <div style="font-size:12px;color:${C.muted};margin-top:6px;">Live on a member’s phone &middot; AreaMates</div>
    </td>
  </tr></table>
  <table cellpadding="0" cellspacing="0" style="margin:0 0 32px;"><tr>
    <td style="padding:0 10px 10px 0;"><a href="https://area-connector.com/contact#book-demo" style="display:inline-block;background:${C.green};color:#FFFFFF;font-size:15px;font-weight:700;text-decoration:none;padding:13px 22px;border-radius:999px;">Book a 15-min walkthrough &rarr;</a></td>
    <td style="padding:0 0 10px;"><a href="${REGISTER}" style="display:inline-block;background:#FFFFFF;color:${C.greenDark};font-size:15px;font-weight:700;text-decoration:none;padding:12px 20px;border-radius:999px;border:1px solid #A7F3D0;">Start free</a></td>
  </tr></table>
  <table cellpadding="0" cellspacing="0" style="border-top:1px solid ${C.line};width:100%;"><tr>
    <td width="68" valign="top" style="padding-top:22px;"><img src="${img.michael}" width="56" height="56" alt="Michael Orizu" style="display:block;border:0;border-radius:50%;"></td>
    <td valign="top" style="padding-top:22px;">
      <div style="font-size:15px;font-weight:700;color:${C.ink};">Michael Orizu</div>
      <div style="font-size:13px;color:${C.muted};">Founder, AreaConnector &middot; <a href="mailto:${REPLY_TO}" style="color:${C.greenDark};text-decoration:none;">${REPLY_TO}</a></div>
    </td>
  </tr></table>
  <p style="margin:30px 0 0;font-size:12px;line-height:1.8;color:${C.muted};">
    Not the right time? <a href="${reply(`Not right now${about}`, 'Hi Michael,\n\nNot right now, thanks.\n')}" style="color:${C.body};">Let me know</a>
    and I won’t follow up. &middot; <a href="${reply(`Unsubscribe${about}`, 'Please remove me from AreaConnector emails.')}" style="color:${C.muted};">Unsubscribe</a><br>
    Area Connector Technologies &middot; RC 9607864 &middot; Lagos, Nigeria
  </p>
</td></tr></table>
</body></html>`,
    text: `${String(text || '').trim()}\n\nBook a 15-min walkthrough: https://area-connector.com/contact#book-demo\n\nMichael Orizu\nFounder, AreaConnector\n${REPLY_TO}`,
  };
  if (preview) return message;
  const { error } = await sendEmail(message);
  if (error) throw Object.assign(new Error(error.message), { name: error.name, statusCode: error.statusCode });
  return { sent: true };
};

// ── Trial ending: check-in + nudge to subscribe (same look as the pitch) ──
const sendTrialEndingEmail = async ({ to, managerName, estateName, trialEndsAt, planName, monthlyPrice }) => {
  if (!process.env.RESEND_API_KEY || !to) return { skipped: true };

  const REPLY_TO  = 'michael@area-connector.com';
  const UPGRADE   = `${FRONTEND_URL}/upgrade`;
  const BOOK      = 'https://area-connector.com/contact#book-demo';
  const firstName = escapeHtml((managerName || '').trim().split(' ')[0] || 'there');
  const estate    = escapeHtml(estateName || 'your estate');
  const plan      = escapeHtml(planName || 'Starter');
  const daysLeft  = trialEndsAt ? Math.max(0, Math.ceil((new Date(trialEndsAt) - Date.now()) / 864e5)) : null;
  const endsLine  = daysLeft === null ? 'soon'
    : daysLeft <= 1 ? (new Date(trialEndsAt).toDateString() === new Date().toDateString() ? 'today' : 'tomorrow')
    : `in ${daysLeft} days`;
  const endDate   = trialEndsAt ? fmtDate(trialEndsAt) : '';

  const reply = (subject, body) =>
    `mailto:${REPLY_TO}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  const about = estateName ? ` (${estateName})` : '';

  const C = { ink: '#0F172A', body: '#475569', muted: '#94A3B8', line: '#E2E8F0', soft: '#F8FAFC', green: '#10B981', greenDark: '#059669', indigo: '#6366F1' };

  // How was it? One tap each — opens a pre-written reply
  const feelings = [
    ['😍', 'Loving it',               'It’s already saving us time'],
    ['🙂', 'It’s been okay',          'Useful, but a few things could be better'],
    ['🧩', 'Stuck on something',      'I could use a hand setting it up'],
    ['⏳', 'Haven’t really tried it', 'Life got busy — can I have a little more time?'],
  ].map(([icon, label, hint]) => `
        <td class="stack" width="50%" valign="top" style="padding:0 4px 8px;">
          <a href="${reply(`My AreaConnector trial: ${label}${about}`, `Hi Michael,\n\nHow the trial went for us: ${label} — ${hint}.\n\n`)}"
             style="display:block;text-decoration:none;background:#FFFFFF;border:1px solid ${C.line};border-radius:12px;padding:13px 14px;">
            <table width="100%" cellpadding="0" cellspacing="0"><tr>
              <td width="32" style="font-size:19px;vertical-align:middle;">${icon}</td>
              <td style="vertical-align:middle;">
                <div style="font-size:15px;font-weight:600;color:${C.ink};">${label}</div>
                <div style="font-size:13px;color:${C.muted};margin-top:1px;">${hint}</div>
              </td>
              <td width="44" style="vertical-align:middle;text-align:right;font-size:12px;font-weight:600;color:${C.greenDark};white-space:nowrap;">Tap &rsaquo;</td>
            </tr></table>
          </a>
        </td>`);
  const feelingGrid = `<tr>${feelings[0]}${feelings[1]}</tr><tr>${feelings[2]}${feelings[3]}</tr>`;

  // What stays switched on once they subscribe
  const keep = [
    ['🚪', 'Visitor passes & gate checks', 'Codes, QR passes and the guard app keep working.'],
    ['💳', 'Dues, receipts & payouts',     'Members keep paying in-app; you keep withdrawing.'],
    ['📣', 'Notices & emergency alerts',   'Everyone stays one tap away.'],
    ['💬', 'Lounge, chat & calls',         'Your community stays connected.'],
  ].map(([icon, t, d]) => `
          <tr>
            <td width="34" valign="top" style="padding:0 0 14px;font-size:18px;">${icon}</td>
            <td valign="top" style="padding:0 0 14px;">
              <div style="font-size:15px;font-weight:600;color:${C.ink};">${t}</div>
              <div style="font-size:14px;line-height:1.5;color:${C.body};margin-top:1px;">${d}</div>
            </td>
          </tr>`).join('');

  const { error } = await sendEmail({
    from: FROM(),
    reply_to: REPLY_TO,
    to,
    subject: `How’s ${estateName || 'your estate'} finding AreaConnector? Your trial ends ${endsLine}`,
    html: `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light">
<title>AreaConnector</title>
<style>
  @media only screen and (max-width:640px) {
    .stack { display:block !important; width:100% !important; padding-left:0 !important; padding-right:0 !important; }
    .phone-col { padding:28px 0 0 !important; }
    .hero-h1 { font-size:26px !important; }
  }
</style></head>
<body style="margin:0;padding:0;background:#FFFFFF;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;color:${C.ink};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">Your free trial ends ${endsLine}. One quick question — and how to keep everything running.</div>
<table width="100%" cellpadding="0" cellspacing="0" style="background:#FFFFFF;"><tr><td align="left" style="padding:28px 32px 36px;text-align:left;">
<table width="100%" cellpadding="0" cellspacing="0" style="width:100%;"><tr><td align="left">

  <!-- Logo -->
  <table cellpadding="0" cellspacing="0" style="margin:0 0 32px;"><tr>
    <td style="vertical-align:middle;padding-right:10px;"><img src="${img.logo}" width="36" height="36" alt="AreaConnector" style="display:block;border:0;border-radius:9px;"></td>
    <td style="vertical-align:middle;font-size:18px;font-weight:800;letter-spacing:-0.02em;color:${C.ink};">Area<span style="color:${C.green};">Connector</span></td>
  </tr></table>

  <!-- Hero: check-in on the left, live phone beside it -->
  <table width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 38px;"><tr>
    <td class="stack" valign="top" style="padding:0 32px 0 0;">
      <div style="font-size:12px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:${C.green};margin:0 0 10px;">${estate} &middot; Trial ends ${endsLine}</div>
      <h1 class="hero-h1" style="margin:0 0 16px;font-size:32px;line-height:1.15;font-weight:800;letter-spacing:-0.03em;color:${C.ink};">
        How has your trial been so far?
      </h1>
      <p style="margin:0 0 14px;font-size:16px;line-height:1.7;color:${C.body};">Hi ${firstName},</p>
      <p style="margin:0 0 14px;font-size:16px;line-height:1.7;color:${C.body};">
        It’s Michael, founder of AreaConnector. Thank you for trying us out with ${estate}.
        Your free trial on the <strong style="color:${C.ink};">${plan}</strong> plan ends <strong style="color:${C.ink};">${endsLine}</strong>${endDate ? ` (${endDate})` : ''},
        and I’d genuinely love to hear how it’s gone.
      </p>
      <p style="margin:0 0 26px;font-size:16px;line-height:1.7;color:${C.body};">
        If it’s been useful, you can keep everything exactly as it is &mdash; your residents, passes, dues and history all stay put.
      </p>
      <table cellpadding="0" cellspacing="0"><tr>
        <td style="padding:0 10px 10px 0;">
          <a href="${UPGRADE}" style="display:inline-block;background:${C.green};color:#FFFFFF;font-size:15px;font-weight:700;text-decoration:none;padding:13px 22px;border-radius:999px;">Keep my site running &rarr;</a>
        </td>
        <td style="padding:0 0 10px;">
          <a href="${BOOK}" style="display:inline-block;background:#FFFFFF;color:${C.greenDark};font-size:15px;font-weight:700;text-decoration:none;padding:12px 20px;border-radius:999px;border:1px solid #A7F3D0;">Book a 15-min walkthrough</a>
        </td>
      </tr></table>
    </td>
    <td class="stack phone-col" width="320" valign="top" style="width:320px;padding:0;">
      <a href="https://area-connector.com" style="display:inline-block;text-decoration:none;">
        <img src="${img.phone()}" width="320" alt="AreaMates app: visitor passes updating live as guests arrive" style="display:block;border:0;width:320px;max-width:100%;height:auto;">
      </a>
      <div style="font-size:12px;color:${C.muted};margin-top:6px;">What your members see &middot; AreaMates</div>
    </td>
  </tr></table>

  <!-- Interactive check-in -->
  <div style="background:${C.soft};border:1px solid ${C.line};border-radius:16px;padding:22px 18px 12px;margin:0 0 38px;">
    <div style="font-size:18px;font-weight:700;letter-spacing:-0.01em;color:${C.ink};margin:0 4px;">How has it been for ${estate}?</div>
    <div style="font-size:13px;color:${C.muted};margin:4px 4px 14px;">Tap one &mdash; it opens a ready-made reply. I read every one myself, and if you need more time or help, just say so.</div>
    <table width="100%" cellpadding="0" cellspacing="0">${feelingGrid}
    </table>
  </div>

  <!-- What stays on -->
  <h2 style="margin:0 0 16px;font-size:19px;font-weight:700;letter-spacing:-0.01em;color:${C.ink};">What keeps working when you subscribe</h2>
  <table width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 22px;">${keep}
  </table>

  <p style="margin:0 0 6px;font-size:16px;line-height:1.7;color:${C.body};">
    ${monthlyPrice ? `${plan} is <strong style="color:${C.ink};">${fmtNGN(monthlyPrice)}/month</strong>, or a little less if you pay yearly.` : 'Pick the plan that fits your site.'}
    You can change plans or cancel anytime from your dashboard.
  </p>
  <p style="margin:0 0 22px;font-size:13px;color:${C.muted};">If the trial ends before you subscribe, nothing is deleted &mdash; you can pick up where you left off.</p>
  <table cellpadding="0" cellspacing="0" style="margin:0 0 36px;"><tr>
    <td style="padding:0 10px 10px 0;">
      <a href="${UPGRADE}" style="display:inline-block;background:${C.green};color:#FFFFFF;font-size:15px;font-weight:700;text-decoration:none;padding:13px 22px;border-radius:999px;">Choose my plan &rarr;</a>
    </td>
    <td style="padding:0 0 10px;">
      <a href="${reply(`More time for ${estateName || 'our estate'}`, `Hi Michael,\n\nCould we get a little more time on the trial? Here's why:\n\n`)}" style="display:inline-block;background:#FFFFFF;color:${C.greenDark};font-size:15px;font-weight:700;text-decoration:none;padding:12px 20px;border-radius:999px;border:1px solid #A7F3D0;">Ask for more time</a>
    </td>
  </tr></table>

  <!-- Sign-off -->
  <table cellpadding="0" cellspacing="0" style="border-top:1px solid ${C.line};padding-top:22px;width:100%;"><tr>
    <td width="68" valign="top" style="padding-top:22px;"><img src="${img.michael}" width="56" height="56" alt="Michael Orizu" style="display:block;border:0;border-radius:50%;"></td>
    <td valign="top" style="padding-top:22px;">
      <div style="font-size:15px;line-height:1.6;color:${C.body};">Whatever you decide, thank you for giving us a try.</div>
      <div style="font-size:15px;font-weight:700;color:${C.ink};margin-top:6px;">Michael Orizu</div>
      <div style="font-size:13px;color:${C.muted};">Founder, AreaConnector &middot; <a href="mailto:${REPLY_TO}" style="color:${C.greenDark};text-decoration:none;">${REPLY_TO}</a></div>
    </td>
  </tr></table>

  <p style="margin:30px 0 0;font-size:12px;line-height:1.8;color:${C.muted};">
    You’re receiving this because ${estate} is on an AreaConnector free trial.<br>
    Area Connector Technologies &middot; RC 9607864 &middot; Lagos, Nigeria
  </p>

</td></tr></table>
</td></tr></table>
</body></html>`,
  });
  if (error) throw Object.assign(new Error(error.message), { name: error.name, statusCode: error.statusCode });

  return { sent: true };
};

// ── Withdrawal receipt email (to estate manager) ─────────────────────────────
const sendWithdrawalReceiptEmail = async ({ to, managerName, estateName, estateCode, amount, bankName, accountNumber, accountName, reference, transferCode, status, createdAt }) => {
  if (!process.env.RESEND_API_KEY) return { skipped: true };

  const isPending  = status === 'pending';
  const maskedAcct = accountNumber
    ? accountNumber.slice(0, -4).replace(/\d/g, '•') + accountNumber.slice(-4)
    : '••••';

  const notes = [
    `Bank: ${bankName || '—'}`,
    `Account: ${accountName || '—'} · ${maskedAcct}`,
    transferCode && transferCode !== 'TRF_test_mock' ? `Transfer Code: ${transferCode}` : null,
    isPending
      ? 'Transfer is processing — typically completes within 5 minutes.'
      : 'Funds have been sent to your bank account.',
  ].filter(Boolean).join('  ·  ');

  const inv = {
    status:        isPending ? 'pending' : 'paid',
    invoiceNumber: reference,
    date:          createdAt || new Date(),
    dueDate:       createdAt || new Date(),
    paidAt:        isPending ? null : (createdAt || new Date()),
    method:        'bank_transfer',
    recordedBy:    null,
    estate:        { name: estateName, address: '', estateCode: estateCode || '' },
    resident:      { name: managerName || 'Manager', unit: 'N/A', email: to, phone: null },
    items: [{
      description: 'Wallet Withdrawal',
      detail:      `${bankName || ''} · ${maskedAcct}`,
      frequency:   'one_time',
      quantity:    1,
      unitPrice:   amount,
      vat:         0,
      total:       amount,
    }],
    subtotal: amount,
    total:    amount,
    notes,
  };

  const pdfBuffer = await generateInvoicePdf(inv);

  await sendEmail({
    from: FROM(),
    to,
    subject: `Withdrawal ${isPending ? 'Initiated' : 'Successful'} — ₦${Number(amount).toLocaleString('en-NG')} | ${estateName}`,
    html: `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="background:#F0F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;margin:0;padding:0;">
<div style="width:100%;max-width:100%;margin:0;">
  <div style="text-align:center;padding:20px 16px 0;margin-bottom:16px;">
    ${brandMark()}
  </div>
  <div style="background:${isPending ? '#FEF3C7' : '#D1FAE5'};border:1px solid ${isPending ? '#FDE68A' : '#A7F3D0'};border-radius:10px;padding:14px 20px;font-size:14px;color:${isPending ? '#92400E' : '#065F46'};line-height:1.6;">
    Hi <strong>${managerName || 'Manager'}</strong>, your withdrawal of <strong>₦${Number(amount).toLocaleString('en-NG')}</strong> from <strong>${estateName}</strong>
    ${isPending ? 'is being processed. Funds typically arrive within 5 minutes.' : 'was successful. Funds have been sent to your bank account.'}
    Your receipt is attached as a PDF.
  </div>
  <p style="text-align:center;font-size:12px;color:#9CA3AF;margin-top:20px;">Powered by Area Connector Technologies &nbsp;&middot;&nbsp; RC 9607864</p>
</div>
</body></html>`,
    attachments: [{
      filename: `withdrawal-${reference}.pdf`,
      content: pdfBuffer.toString('base64'),
    }],
  });

  return { sent: true };
};

// ── Withdrawal rejected email (to estate manager) ──────────────────────────
const sendWithdrawalRejectedEmail = async ({ to, managerName, estateName, amount, reference, reason }) => {
  if (!process.env.RESEND_API_KEY) return { skipped: true };

  await sendEmail({
    from: FROM(),
    to,
    subject: `Withdrawal declined — ₦${Number(amount).toLocaleString('en-NG')} | ${estateName}`,
    html: `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="background:#F0F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;margin:0;padding:0;">
<div style="width:100%;max-width:100%;margin:0;">
  <div style="text-align:center;padding:20px 16px 0;margin-bottom:16px;">
    ${brandMark()}
  </div>
  <div style="background:#FEE2E2;border:1px solid #FCA5A5;border-radius:10px;padding:14px 20px;font-size:14px;color:#991B1B;line-height:1.6;">
    Hi <strong>${managerName || 'Manager'}</strong>, your withdrawal request of
    <strong>₦${Number(amount).toLocaleString('en-NG')}</strong> from <strong>${estateName}</strong>
    (ref <code>${reference}</code>) was declined by the admin.
    <br/><br/>
    <strong>Reason:</strong> ${reason || 'Not specified'}
    <br/><br/>
    The amount is credited back to your wallet. You can submit a new request anytime.
  </div>
  <p style="text-align:center;font-size:12px;color:#9CA3AF;margin-top:20px;">Powered by Area Connector Technologies &nbsp;&middot;&nbsp; RC 9607864</p>
</div>
</body></html>`,
  });

  return { sent: true };
};

// ── Marketing / campaign email ──────────────────────────────────────────────
const sendCampaignEmail = async ({ to, name, subject, preheader, htmlBody, ctaUrl, ctaText, theme, brand }) => {
  if (!process.env.RESEND_API_KEY) return { skipped: true };

  const primary   = theme?.primaryColor    || '#059669';
  const accent    = theme?.accentColor     || '#34D399';
  const brandName = brand?.name            || 'AreaConnector';
  const logoUrl   = brand?.logoUrl         || '';
  const social    = brand?.social || {
    twitter:   process.env.BRAND_TWITTER_URL   || '',
    instagram: process.env.BRAND_INSTAGRAM_URL || 'https://www.instagram.com/areaconnect.pro/',
    linkedin:  process.env.BRAND_LINKEDIN_URL  || '',
    website:   process.env.BRAND_WEBSITE_URL   || 'https://area-connector.com',
  };

  const nameFallback = (name || '').trim() || 'there';
  const personalize = (s) => String(s || '').replace(/\{\{name\}\}/g, nameFallback);

  const finalSubject   = personalize(subject);
  const finalPreheader = personalize(preheader);
  const finalBody      = personalize(htmlBody);

  const cta = ctaUrl
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:28px 0 8px;">
         <tr><td align="center">
           <a href="${ctaUrl}" style="display:inline-block;background:linear-gradient(135deg,${primary},${accent});color:#ffffff;text-decoration:none;padding:15px 34px;border-radius:12px;font-weight:700;font-size:15px;letter-spacing:-0.01em;box-shadow:0 6px 18px ${primary}44;">
             ${ctaText || 'Get Started'}
           </a>
         </td></tr>
       </table>`
    : '';

  const preheaderBlock = finalPreheader
    ? `<div style="display:none !important;visibility:hidden;opacity:0;color:transparent;height:0;width:0;overflow:hidden;mso-hide:all;">${finalPreheader}</div>`
    : '';

  const logoBlock = logoUrl
    ? `<img src="${logoUrl}" alt="${brandName}" style="height:36px;display:inline-block;" />`
    : brandName === 'AreaConnector'
    ? brandMark({ size: 24 })
    : `<span style="font-size:24px;font-weight:800;letter-spacing:-0.03em;color:#0F172A;">${
        brandName.startsWith('Area')
          ? `Area<span style="color:${primary};">${brandName.slice(4) || 'Connector'}</span>`
          : brandName
      }</span>`;

  // Social icon buttons — text-based glyphs work reliably across email clients
  const socialIcon = (href, glyph, aria) => `<a href="${href}" aria-label="${aria}" style="display:inline-block;width:36px;height:36px;line-height:36px;text-align:center;border-radius:50%;background:${primary};color:#ffffff;text-decoration:none;font-family:'Helvetica Neue',Arial,sans-serif;font-weight:700;font-size:14px;margin:0 4px;">${glyph}</a>`;

  const socialRow = `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 18px;">
      <tr><td align="center">
        ${social.twitter   ? socialIcon(social.twitter,   '𝕏',  'Twitter / X')  : ''}
        ${social.instagram ? socialIcon(social.instagram, 'IG', 'Instagram')     : ''}
        ${social.linkedin  ? socialIcon(social.linkedin,  'in', 'LinkedIn')      : ''}
        ${social.website   ? socialIcon(social.website,   '↗',  'Website')       : ''}
      </td></tr>
    </table>`;

  await sendEmail({
    from: FROM(),
    to,
    subject: finalSubject,
    html: `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${finalSubject}</title></head>
<body style="background:#F0F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0F172A;margin:0;padding:0;">
${preheaderBlock}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width:100%;max-width:100%;margin:0;">
  <tr><td align="center" style="padding:8px 0 20px;">${logoBlock}</td></tr>

  <tr><td style="background:#ffffff;border-radius:0;box-shadow:none;overflow:hidden;">
    <div style="height:6px;background:linear-gradient(90deg,${primary} 0%,${accent} 100%);"></div>
    <div style="padding:36px 34px 30px;">
      <div style="font-size:15px;color:#0F172A;line-height:1.7;">
        ${finalBody}
      </div>
      ${cta}
    </div>
  </td></tr>

  <tr><td align="center" style="padding:28px 20px 8px;">
    ${socialRow}
    <p style="font-size:12px;color:#64748B;margin:0 0 4px;font-weight:600;letter-spacing:-0.01em;">${brandName} — your estate, together.</p>
    <p style="font-size:11px;color:#94A3B8;margin:0 0 12px;">Powered by Area Connector Technologies · RC 9607864</p>
    <p style="font-size:11px;color:#CBD5E1;margin:0;">You're receiving this because you signed up for ${brandName}.<br/>
      <a href="${social.website || '#'}" style="color:#94A3B8;text-decoration:underline;">Manage preferences</a> · <a href="${social.website || '#'}" style="color:#94A3B8;text-decoration:underline;">Unsubscribe</a>
    </p>
  </td></tr>
</table>
</body></html>`,
  });

  return { sent: true };
};


// ── Emergency alert emails ──────────────────────────────────────────────────
// Sent alongside the real-time socket alert so anyone without the app open
// still hears about it. Uses Resend's batch API (≤100 per request) — firing
// one request per recipient trips Resend's rate limit on large estates.
const ALERT_TYPE_LABEL = {
  security: 'Security threat', fire: 'Fire emergency', medical: 'Medical emergency',
  noise: 'Noise complaint', other: 'Alert',
};
const ALERT_SEVERITY_COLOR = { critical: '#B91C1C', high: '#DC2626', medium: '#D97706', low: '#2563EB' };
const APP_URL_BY_ROLE = {
  resident:       process.env.RESIDENTS_URL || 'https://areamates.area-connector.com',
  estate_manager: process.env.CLIENT_URL    || 'https://manager.area-connector.com',
  super_admin:    process.env.CLIENT_URL    || 'https://manager.area-connector.com',
  security:       process.env.SECURITY_URL  || 'https://areaguards.area-connector.com',
};

const escapeHtml = (v) => String(v ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const buildAlertEmailHtml = ({ name, estateName, alert, raisedBy, isBroadcast, url }) => {
  const sev    = alert.severity || 'high';
  const color  = ALERT_SEVERITY_COLOR[sev] || ALERT_SEVERITY_COLOR.high;
  const label  = ALERT_TYPE_LABEL[alert.type] || 'Alert';
  const title  = escapeHtml(alert.title || label);
  const rows = [
    ['Type', label],
    ['Severity', sev.charAt(0).toUpperCase() + sev.slice(1)],
    alert.location && ['Location', alert.location],
    raisedBy?.unit && ['Unit', raisedBy.unit],
    raisedBy?.name && [isBroadcast ? 'Sent by' : 'Raised by', `${raisedBy.name}${raisedBy.roleLabel ? ` (${raisedBy.roleLabel})` : ''}`],
    (alert.contactNumber || raisedBy?.phone) && ['Contact', alert.contactNumber || raisedBy.phone],
    ['Time', new Date(alert.createdAt || Date.now()).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Lagos' })],
  ].filter(Boolean);

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="background:#F1F5F9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;margin:0;padding:0;">
<div style="width:100%;max-width:100%;margin:0;background:#fff;border-radius:0;overflow:hidden;border:0;">
  <div style="background:${color};padding:22px 24px;color:#fff;">
    <div style="margin:0 0 14px;">${brandMark({ dark: true, size: 15, hosted: true })}</div>
    <div style="font-size:11px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;opacity:.85;">
      ${isBroadcast ? 'Emergency broadcast' : 'Emergency alert'} &middot; ${escapeHtml(estateName)}
    </div>
    <div style="font-size:22px;font-weight:800;line-height:1.25;margin-top:6px;">${title}</div>
  </div>
  <div style="padding:22px 24px;">
    <p style="margin:0 0 14px;font-size:15px;color:#334155;">Hi ${escapeHtml((name || 'there').split(' ')[0])},</p>
    ${alert.note ? `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#0F172A;background:#F8FAFC;border-left:3px solid ${color};padding:12px 14px;border-radius:6px;">${escapeHtml(alert.note)}</p>` : ''}
    ${alert.actionRequired ? `<p style="margin:0 0 16px;font-size:14px;line-height:1.5;color:#92400E;background:#FFFBEB;border:1px solid #FDE68A;padding:10px 14px;border-radius:8px;"><strong>What to do:</strong> ${escapeHtml(alert.actionRequired)}</p>` : ''}
    <table style="width:100%;border-collapse:collapse;font-size:14px;margin-bottom:20px;">
      ${rows.map(([k, v]) => `<tr><td style="padding:7px 0;color:#64748B;width:110px;vertical-align:top;">${k}</td><td style="padding:7px 0;color:#0F172A;font-weight:600;">${escapeHtml(v)}</td></tr>`).join('')}
    </table>
    <a href="${url}" style="display:block;text-align:center;background:#0F172A;color:#fff;text-decoration:none;font-weight:700;font-size:15px;padding:14px;border-radius:10px;">Open alerts</a>
    <p style="margin:16px 0 0;font-size:12px;color:#94A3B8;line-height:1.5;">In immediate danger? Call 112 (Nigeria emergency line) first.</p>
  </div>
</div>
<p style="text-align:center;font-size:11px;color:#94A3B8;margin:0;padding:14px 16px 20px;">AreaConnector &middot; ${escapeHtml(estateName)}</p>
</body></html>`;
};

/**
 * recipients: [{ email, name, role }]
 * raisedBy:   { name, phone, unit, roleLabel }
 */
const sendEmergencyAlertEmails = async ({ recipients, alert, estateName, raisedBy, isBroadcast }) => {
  if (!process.env.RESEND_API_KEY || !recipients?.length) return { skipped: true, sent: 0 };
  const label   = ALERT_TYPE_LABEL[alert.type] || 'Alert';
  const subject = `🚨 ${isBroadcast ? 'Emergency broadcast' : label}: ${alert.title || label} — ${estateName}`;
  const emails  = recipients.filter((r) => !isDemoEmail(r.email)).map((r) => ({
    from: FROM(),
    to: r.email,
    subject,
    html: buildAlertEmailHtml({
      name: r.name, estateName, alert, raisedBy, isBroadcast,
      url: `${APP_URL_BY_ROLE[r.role] || APP_URL_BY_ROLE.resident}/alerts`,
    }),
  }));

  let sent = 0;
  for (let i = 0; i < emails.length; i += 100) {
    const chunk = emails.slice(i, i + 100);
    try {
      const { error } = await getResend().batch.send(chunk);
      if (error) console.error('[alert email] batch error', error.message || error);
      else sent += chunk.length;
    } catch (e) {
      console.error('[alert email] batch failed', e.message);
    }
    if (i + 100 < emails.length) await new Promise((r) => setTimeout(r, 600)); // stay under rate limit
  }
  return { sent };
};


// ── Neighbour buzz ──────────────────────────────────────────────────────────
const BUZZ_COPY = {
  checkin:         { emoji: '👋', headline: (n) => `${n} is checking up on you`, line: 'just wanted to see how you\'re doing.' },
  greeting:        { emoji: '😊', headline: (n) => `${n} says hello`, line: 'sent you a friendly hello.' },
  thinking_of_you: { emoji: '💛', headline: (n) => `${n} is thinking of you`, line: 'is thinking of you today.' },
};

const sendBuzzEmail = async ({ to, toName, fromName, fromPhotoUrl, fromUnit, estateName, kind = 'checkin', message, appUrl, fromIsManager = false }) => {
  if (!process.env.RESEND_API_KEY || !to) return { skipped: true };
  const copy = BUZZ_COPY[kind] || BUZZ_COPY.checkin;
  const first = (s) => escapeHtml((s || '').split(' ')[0] || 'there');
  const initials = escapeHtml((fromName || '?').split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase());
  const avatar = fromPhotoUrl
    ? `<img src="${fromPhotoUrl}" width="88" height="88" alt="${escapeHtml(fromName)}" style="display:block;width:88px;height:88px;border-radius:50%;object-fit:cover;border:4px solid #fff;box-shadow:0 6px 18px rgba(79,70,229,.25);margin:0 auto;">`
    : `<div style="width:88px;height:88px;border-radius:50%;background:#6366F1;color:#fff;font-size:32px;font-weight:800;line-height:88px;text-align:center;border:4px solid #fff;margin:0 auto;">${initials}</div>`;

  await sendEmail({
    from: FROM(),
    to,
    subject: `${copy.emoji} ${copy.headline(fromName || 'Someone on your site')}`,
    html: `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="background:#EEF2FF;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;margin:0;padding:0;">
<div style="width:100%;max-width:100%;margin:0;background:#fff;border-radius:0;overflow:hidden;border:0;">
  <div style="background:linear-gradient(135deg,#312E81,#4F46E5 60%,#818CF8);height:108px;text-align:center;">
    <div style="padding-top:14px;">${brandMark({ dark: true, size: 15 })}</div>
  </div>
  <div style="margin-top:-52px;text-align:center;padding:0 24px;">
    ${avatar}
    <div style="font-size:12px;color:#6366F1;font-weight:700;letter-spacing:.12em;text-transform:uppercase;margin-top:14px;">${fromIsManager ? 'Check-in from estate management' : 'Neighbour buzz'} · ${escapeHtml(estateName)}</div>
    <h1 style="font-size:22px;line-height:1.3;color:#0F172A;margin:6px 0 4px;">${copy.emoji} ${escapeHtml(copy.headline(fromName || 'Someone on your site'))}</h1>
    <div style="font-size:14px;color:#64748B;">${escapeHtml(fromName || 'Someone on your site')}${fromUnit ? ` &middot; ${escapeHtml(fromUnit)}` : ''}</div>
  </div>
  <div style="padding:22px 28px 28px;">
    <p style="font-size:15px;line-height:1.6;color:#334155;margin:0 0 14px;">Hi ${first(toName)}, ${escapeHtml((fromName || 'someone').split(' ')[0])} ${copy.line}</p>
    ${message ? `<p style="font-size:15px;line-height:1.6;color:#0F172A;background:#F5F3FF;border-left:3px solid #6366F1;padding:12px 14px;border-radius:8px;margin:0 0 18px;">“${escapeHtml(message)}”</p>` : ''}
    <a href="${appUrl}" style="display:block;text-align:center;background:#4F46E5;color:#fff;text-decoration:none;font-weight:700;font-size:15px;padding:14px;border-radius:12px;">${fromIsManager ? `Call ${first(fromName)} back (free)` : `Buzz back or call ${first(fromName)}`}</a>
    <p style="font-size:12px;color:#94A3B8;line-height:1.5;margin:16px 0 0;text-align:center;">${fromIsManager ? 'Sent by your management via AreaMates.' : 'You can hide yourself from the directory in AreaMates → Settings → Privacy.'}</p>
  </div>
</div>
</body></html>`,
  });
  return { sent: true };
};


// ── Call-credit receipts (purchase or AreaConnector gift) ─────────────────────
const sendCreditReceiptEmail = async ({ to, name, inv, pdf }) => {
  if (!process.env.RESEND_API_KEY || !to) return { skipped: true };
  const { isGift, credits, balanceAfter, note } = inv.meta || {};
  const first = escapeHtml((name || 'there').split(' ')[0]);
  const naira = (n) => `₦${Number(n || 0).toLocaleString('en-NG')}`;
  const value = Math.abs(inv.items[0]?.total || 0);
  const appUrl = `${process.env.RESIDENTS_URL || 'https://areamates.area-connector.com'}/neighbours`;
  const headline = isGift ? `🎁 You've received ${credits} free call credits` : `Payment received — ${credits} call credits added`;
  const rows = [
    ['Credits', `${credits} (≈ ${credits} min of neighbour calls)`],
    isGift ? ['Value', `${naira(value)} — on us`] : ['Amount paid', naira(inv.total)],
    ['New balance', `${balanceAfter ?? '—'} credits`],
    ['Receipt no.', inv.invoiceNumber],
    ['Date', new Date(inv.date).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Lagos' })],
  ];

  await sendEmail({
    from: FROM(),
    to,
    subject: isGift ? `🎁 ${credits} free call credits from AreaConnector` : `Receipt: ${credits} call credits — ${naira(inv.total)}`,
    html: `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="background:#EEF2FF;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;margin:0;padding:0;">
<div style="width:100%;max-width:100%;margin:0;background:#fff;border-radius:0;overflow:hidden;border:0;">
  <div style="background:linear-gradient(135deg,#312E81,#4F46E5 60%,#818CF8);padding:26px 28px;color:#fff;">
    <div style="margin:0 0 14px;">${brandMark({ dark: true, size: 15 })}</div>
    <div style="font-size:11px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;opacity:.85;">${isGift ? 'Gift credits' : 'Call credits receipt'} &middot; AreaMates</div>
    <div style="font-size:22px;font-weight:800;line-height:1.3;margin-top:6px;">${escapeHtml(headline)}</div>
  </div>
  <div style="padding:24px 28px;">
    <p style="font-size:15px;color:#334155;line-height:1.6;margin:0 0 16px;">Hi ${first}, ${isGift
      ? 'AreaConnector has added free call credits to your account. Use them to call people on your site from AreaMates.'
      : 'thanks for your purchase. Your call credits are ready to use.'}</p>
    ${isGift && note ? `<p style="font-size:15px;line-height:1.6;color:#0F172A;background:#F5F3FF;border-left:3px solid #6366F1;padding:12px 14px;border-radius:8px;margin:0 0 16px;">“${escapeHtml(note)}”</p>` : ''}
    <table style="width:100%;border-collapse:collapse;font-size:14px;margin-bottom:20px;">
      ${rows.map(([k, v]) => `<tr><td style="padding:7px 0;color:#64748B;width:120px;">${k}</td><td style="padding:7px 0;color:#0F172A;font-weight:600;">${escapeHtml(v)}</td></tr>`).join('')}
    </table>
    <a href="${appUrl}" style="display:block;text-align:center;background:#4F46E5;color:#fff;text-decoration:none;font-weight:700;font-size:15px;padding:14px;border-radius:12px;">Open AreaMates</a>
    <p style="font-size:12px;color:#94A3B8;line-height:1.5;margin:16px 0 0;">Your ${isGift ? 'gift receipt' : 'invoice'} (${escapeHtml(inv.invoiceNumber)}.pdf) is attached. Credits never expire. Calls to security and estate management are always free.</p>
  </div>
</div>
<p style="text-align:center;font-size:11px;color:#94A3B8;margin:0;padding:14px 16px 20px;">Powered by Area Connector Technologies &middot; RC 9607864</p>
</body></html>`,
    attachments: pdf ? [{ filename: `${inv.invoiceNumber}.pdf`, content: pdf.toString('base64') }] : undefined,
  });
  return { sent: true };
};

// ── Admin onboarding: manager welcome (one or many estates) ───────────────────
const MANAGER_APP = () => process.env.ESTATE_MANAGER_URL || 'https://manager.area-connector.com';

const onboardShell = ({ eyebrow, title, body }) => `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="background:#F0F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;margin:0;padding:0;">
<div style="width:100%;max-width:100%;margin:0;">
  <div style="text-align:center;padding:20px 16px 0;margin-bottom:24px;">${brandMark()}</div>
  <div style="background:#fff;">
    <div style="background:linear-gradient(135deg,#10B981,#059669);padding:28px 32px;">
      <p style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:rgba(255,255,255,0.75);margin:0 0 6px;">${eyebrow}</p>
      <h1 style="font-size:22px;font-weight:800;color:#fff;letter-spacing:-0.02em;margin:0;">${title}</h1>
    </div>
    <div style="padding:32px;">${body}</div>
  </div>
  <p style="text-align:center;font-size:12px;color:#9CA3AF;margin-top:20px;">
    Not expecting this? You can ignore this email. &nbsp;&middot;&nbsp; Powered by Area Connector Technologies &middot; RC 9607864
  </p>
</div>
</body></html>`;

const sendManagerOnboardEmail = async ({ to, name, estates = [], tempPassword, trialDays }) => {
  if (!process.env.RESEND_API_KEY) return { skipped: true };
  const names = estates.map(e => e.name);
  const list = estates.map(e => `
        <tr><td width="22" valign="top" style="padding:0 0 10px;color:#10B981;font-weight:800;">&check;</td>
            <td style="padding:0 0 10px;font-size:14px;color:#0F172A;"><strong>${escapeHtml(e.name)}</strong>
              <span style="color:#64748B;"> &middot; code ${escapeHtml(e.estateCode || '')}</span></td></tr>`).join('');
  const login = tempPassword ? `
      <div style="background:#F9FAFB;border:1px solid #E5E7EB;border-radius:12px;padding:24px;margin-bottom:28px;">
        <p style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.08em;color:#9CA3AF;margin:0 0 4px;">Email</p>
        <p style="font-size:15px;font-weight:600;color:#111827;margin:0 0 16px;">${escapeHtml(to)}</p>
        <div style="border-top:1px solid #E5E7EB;padding-top:16px;">
          <p style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.08em;color:#9CA3AF;margin:0 0 8px;">Temporary password</p>
          <p style="font-family:'Courier New',Courier,monospace;font-size:22px;font-weight:800;letter-spacing:0.08em;color:#047857;background:#F0FDF9;border:1px solid #A7F3D0;border-radius:8px;padding:10px 14px;display:inline-block;margin:0;">${escapeHtml(tempPassword)}</p>
        </div>
      </div>` : `
      <p style="font-size:14px;color:#374151;line-height:1.6;margin:0 0 24px;">Sign in with your existing AreaConnector login &mdash; the new ${names.length > 1 ? 'sites are' : 'site is'} already in your site switcher.</p>`;

  const { error } = await sendEmail({
    from: FROM(),
    to,
    subject: names.length > 1
      ? `${names.length} estates are ready for you on AreaConnector`
      : `${names[0] || 'Your site'} is ready on AreaConnector`,
    html: onboardShell({
      eyebrow: 'Manager &middot; AreaConnector',
      title: names.length > 1 ? 'Your sites are set up' : 'Your site is set up',
      body: `
      <p style="font-size:15px;color:#374151;line-height:1.6;margin:0 0 22px;">
        Hi <strong>${escapeHtml(name || 'there')}</strong>, the AreaConnector team has set up ${names.length > 1 ? 'these sites' : 'this site'} for you to manage${trialDays ? ` &mdash; with a <strong>${trialDays}-day free trial</strong>` : ''}.
      </p>
      <table cellpadding="0" cellspacing="0" style="margin:0 0 24px;">${list}</table>
      ${login}
      <div style="text-align:center;margin-bottom:24px;">
        <a href="${MANAGER_APP()}/login" style="display:inline-block;background:linear-gradient(135deg,#10B981,#059669);color:#fff;font-weight:700;font-size:15px;text-decoration:none;padding:14px 40px;border-radius:10px;">Open your dashboard &rarr;</a>
      </div>
      <p style="font-size:13px;color:#64748B;line-height:1.6;margin:0;">Share each site code with your members and guards so they can join from the AreaMates and Guard apps.</p>`,
    }),
  });
  if (error) throw Object.assign(new Error(error.message), { name: error.name, statusCode: error.statusCode });
  return { sent: true };
};

// ── Admin onboarding: invite a manager to self-onboard ────────────────────────
const sendOnboardingInviteEmail = async ({ to, name, estateName, link, note, trialDays = 14 }) => {
  if (!process.env.RESEND_API_KEY) return { skipped: true };
  const { error } = await sendEmail({
    from: FROM(),
    to,
    subject: `Set up ${estateName || 'your estate'} on AreaConnector`,
    html: onboardShell({
      eyebrow: `${escapeHtml(estateName || 'Your estate')} &middot; Invitation`,
      title: 'You’re invited to AreaConnector',
      body: `
      <p style="font-size:15px;color:#374151;line-height:1.6;margin:0 0 18px;">
        Hi <strong>${escapeHtml(name || 'there')}</strong>, we&rsquo;ve reserved a place for <strong>${escapeHtml(estateName || 'your estate')}</strong> on AreaConnector &mdash; visitor passes, dues, security alerts and a resident community in one place.
      </p>
      ${note ? `<div style="border-left:3px solid #10B981;background:#F0FDF9;padding:12px 16px;border-radius:0 8px 8px 0;margin:0 0 22px;font-size:14px;color:#065F46;line-height:1.6;">${escapeHtml(note)}</div>` : ''}
      <p style="font-size:14px;color:#374151;line-height:1.6;margin:0 0 26px;">It takes about two minutes. Your details are filled in already &mdash; just choose a password. You get a <strong>${trialDays}-day free trial</strong>, no card needed.</p>
      <div style="text-align:center;margin-bottom:24px;">
        <a href="${link}" style="display:inline-block;background:linear-gradient(135deg,#10B981,#059669);color:#fff;font-weight:700;font-size:15px;text-decoration:none;padding:14px 40px;border-radius:10px;">Set up my site &rarr;</a>
      </div>
      <p style="font-size:12px;color:#94A3B8;line-height:1.6;margin:0;text-align:center;">This invitation expires in 30 days.</p>`,
    }),
  });
  if (error) throw Object.assign(new Error(error.message), { name: error.name, statusCode: error.statusCode });
  return { sent: true };
};

// ── AreaConnector FM: invite a guest / estate leader onto a show ────────────────
const ROLE_LABEL = { guest: 'Guest', co_host: 'Co-host', estate_leader: 'Community leader', expert: 'Expert guest' };
const sendPodcastInviteEmail = async ({ to, name, role, showTitle, hostName, when, topic, link }) => {
  if (!process.env.RESEND_API_KEY) return { skipped: true };
  const r = ROLE_LABEL[role] || 'Guest';
  const { error } = await sendEmail({
    from: FROM(),
    to,
    subject: `You're invited on AreaConnector FM — "${showTitle}"`,
    html: onboardShell({
      eyebrow: `AreaConnector FM &middot; ${escapeHtml(r)}`,
      title: 'You’re invited to speak',
      body: `
      <p style="font-size:15px;color:#374151;line-height:1.6;margin:0 0 18px;">
        Hi <strong>${escapeHtml(name || 'there')}</strong>, ${escapeHtml(hostName || 'AreaConnector FM')} would love to have you as <strong>${escapeHtml(r.toLowerCase())}</strong> on <strong>&ldquo;${escapeHtml(showTitle)}&rdquo;</strong>, streamed live to residents across AreaConnector estates.
      </p>
      <table cellpadding="0" cellspacing="0" style="width:100%;margin:0 0 22px;border:1px solid #E5E7EB;border-radius:12px;">
        ${when ? `<tr><td style="padding:12px 16px;font-size:12px;color:#6B7280;width:110px;">When</td><td style="padding:12px 16px;font-size:14px;color:#111827;font-weight:600;">${escapeHtml(when)}</td></tr>` : ''}
        ${topic ? `<tr><td style="padding:12px 16px;font-size:12px;color:#6B7280;border-top:1px solid #F3F4F6;">Your topic</td><td style="padding:12px 16px;font-size:14px;color:#111827;border-top:1px solid #F3F4F6;">${escapeHtml(topic)}</td></tr>` : ''}
        <tr><td style="padding:12px 16px;font-size:12px;color:#6B7280;border-top:1px solid #F3F4F6;">You need</td><td style="padding:12px 16px;font-size:14px;color:#111827;border-top:1px solid #F3F4F6;">A phone or laptop with a microphone &mdash; no app to install</td></tr>
      </table>
      <div style="text-align:center;margin-bottom:22px;">
        <a href="${link}" style="display:inline-block;background:linear-gradient(135deg,#10B981,#059669);color:#fff;font-weight:700;font-size:15px;text-decoration:none;padding:14px 40px;border-radius:10px;">Join the show &rarr;</a>
      </div>
      <p style="font-size:12.5px;color:#64748B;line-height:1.6;margin:0;text-align:center;">Open the link a few minutes before the show starts. The host will bring you on air.</p>`,
    }),
  });
  if (error) throw Object.assign(new Error(error.message), { name: error.name, statusCode: error.statusCode });
  return { sent: true };
};


// ── Dues enforcement (notice / restricted / restored) ────────────────────────
// `lines` are plain-text paragraphs; `items` an optional bullet list. All text
// is escaped here, so callers can pass manager-written notes safely.
const DUES_EMAIL_TONE = {
  notice:   { color: '#D97706', label: 'Notice of unpaid dues' },
  applied:  { color: '#DC2626', label: 'Some services paused' },
  restored: { color: '#10B981', label: 'Services restored' },
};
const sendDuesEnforcementEmail = async ({ to, name, estateName, kind, subject, lines = [], items = [] }) => {
  if (!process.env.RESEND_API_KEY) return { skipped: true };
  const tone = DUES_EMAIL_TONE[kind] || DUES_EMAIL_TONE.notice;
  const paras = lines.map((l) => `<p style="font-size:14px;color:#374151;line-height:1.65;margin-bottom:14px;">${escapeHtml(l)}</p>`).join('');
  const list = items.length
    ? `<ul style="margin:0 0 18px 18px;padding:0;">${items.map((i) => `<li style="font-size:14px;color:#374151;line-height:1.6;margin-bottom:4px;">${escapeHtml(i)}</li>`).join('')}</ul>`
    : '';
  await sendEmail({
    from: FROM(),
    to,
    subject: `[${estateName}] ${subject}`,
    html: `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>*{box-sizing:border-box;margin:0;padding:0}</style></head>
<body style="background:#F0F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;margin:0;padding:0;">
<div style="width:100%;max-width:100%;margin:0;">
  <div style="text-align:center;padding:20px 16px 0;margin-bottom:24px;">${brandMark()}</div>
  <div style="background:#fff;">
    <div style="background:linear-gradient(135deg,${tone.color},${tone.color}cc);padding:28px 32px;">
      <p style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:rgba(255,255,255,0.75);margin-bottom:6px;">${escapeHtml(estateName)}</p>
      <h1 style="font-size:22px;font-weight:800;color:#fff;letter-spacing:-0.02em;">${tone.label}</h1>
    </div>
    <div style="padding:32px;">
      <p style="font-size:15px;color:#374151;line-height:1.6;margin-bottom:18px;">Hi <strong>${escapeHtml(name || 'there')}</strong>,</p>
      ${paras}
      ${list}
      <a href="${RESIDENTS_APP_URL}/payments" style="display:inline-block;background:#10B981;color:#fff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 22px;border-radius:10px;margin-top:6px;">View my bills</a>
      <p style="font-size:12px;color:#6B7280;line-height:1.6;margin-top:22px;">Your own entry to your home, emergency alerts and medical or emergency visitors are never affected. If you believe this is a mistake, you can dispute it from the Payments page in the app.</p>
    </div>
  </div>
  <p style="text-align:center;font-size:12px;color:#9CA3AF;margin-top:20px;">Powered by Area Connector Technologies &nbsp;&middot;&nbsp; RC 9607864</p>
</div>
</body></html>`,
  });
  return { sent: true };
};

module.exports = {
  sendEmail,
  FROM,
  getPitchAssets,
  sendDuesEnforcementEmail,
  sendPodcastInviteEmail,
  sendManagerOnboardEmail,
  sendOnboardingInviteEmail,
  sendCreditReceiptEmail,
  sendBuzzEmail,
  sendEmergencyAlertEmails,
  sendVisitorPass,
  sendInviteEmail,
  sendTeamInviteEmail,
  sendHouseholdInviteEmail,
  sendManagerNotificationEmail,
  sendPaymentReceiptEmail,
  sendWithdrawalReceiptEmail,
  sendWithdrawalRejectedEmail,
  sendSubscriptionReminderEmail,
  sendCompGiftEmail,
  sendRenewalReceiptEmail,
  sendPlanAssignedEmail,
  sendSubscriptionExpiredEmail,
  sendLiveAnnouncementEmail,
  sendPasswordResetRequestEmail,
  generateInvoiceHtml,
  sendPitchEmail,
  prospectSector,
  sendTemplatedEmail,
  sendTrialEndingEmail,
  sendCampaignEmail,
};
