const path = require('path');
const express = require('express');
const cookieSession = require('cookie-session');
const { OAuth2Client } = require('google-auth-library');
const db = require('./lib/sheets');
const calc = require('./lib/calc');

const PORT = process.env.PORT || 3000;
const CLIENT_ID = (process.env.GOOGLE_CLIENT_ID || '').trim();
const ALLOWED = (process.env.ALLOWED_EMAIL || '')
  .split(',')
  .map((e) => e.trim().toLowerCase())
  .filter(Boolean);
const PROD = process.env.NODE_ENV === 'production' || !!process.env.RENDER;

const app = express();
app.set('trust proxy', 1);
app.use(express.json());
app.use(
  cookieSession({
    name: 'yp',
    secret: process.env.SESSION_SECRET || 'dev-only-secret',
    maxAge: 30 * 24 * 60 * 60 * 1000, // stay signed in for 30 days
    sameSite: 'lax',
    secure: PROD,
    httpOnly: true,
  })
);
app.use(express.static(path.join(__dirname, 'public')));

app.get('/healthz', (req, res) => res.send('ok'));

// ---------- Sign in with Google ----------
const oauth = new OAuth2Client(CLIENT_ID);
app.get('/api/public-config', (req, res) => res.json({ clientId: CLIENT_ID }));

app.post('/auth/google', async (req, res) => {
  try {
    const ticket = await oauth.verifyIdToken({ idToken: req.body.credential, audience: CLIENT_ID });
    const p = ticket.getPayload();
    const email = (p.email || '').toLowerCase();
    if (!p.email_verified || !ALLOWED.includes(email)) {
      return res.status(403).json({ error: 'This Google account is not allowed.' });
    }
    req.session.email = email;
    req.session.name = p.given_name || p.name || email;
    res.json({ email, name: req.session.name });
  } catch (e) {
    res.status(401).json({ error: 'Sign-in failed. Please try again.' });
  }
});

app.post('/auth/logout', (req, res) => {
  req.session = null;
  res.json({ ok: true });
});

app.use('/api', (req, res, next) => {
  if (req.session && req.session.email && ALLOWED.includes(req.session.email)) return next();
  res.status(401).json({ error: 'Please sign in.' });
});

const wrap = (fn) => (req, res) =>
  fn(req, res).catch((e) => {
    console.error(e);
    res.status(e.status || 500).json({ error: e.publicMessage || 'Something went wrong talking to Google Sheets.' });
  });

function bad(msg) {
  const e = new Error(msg);
  e.status = 400;
  e.publicMessage = msg;
  return e;
}

function dateParts(d) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d || '')) throw bad('Please pick a valid date.');
  const [y, m] = d.split('-').map(Number);
  return { Date: d, Month: m, Year: y, Quarter: 'Q' + Math.ceil(m / 3) };
}

function amountOf(v) {
  const n = Number(v);
  if (!isFinite(n) || n <= 0) throw bad('Please enter an amount above zero.');
  return Math.round(n * 100) / 100;
}

// ---------- API ----------
app.get('/api/me', (req, res) => res.json({ email: req.session.email, name: req.session.name }));

app.get(
  '/api/meta',
  wrap(async (req, res) => {
    const a = await db.readAttributes();
    res.json({
      ...a,
      cashTypes: ['Opening Balance', 'Transfer', 'Adjustment In', 'Adjustment Out'],
      investTxnTypes: ['Buy', 'Sell', 'Opening Balance'],
    });
  })
);

app.get(
  '/api/actuals',
  wrap(async (req, res) => {
    const year = Number(req.query.year);
    const month = Number(req.query.month);
    const rows = (await db.readTab('Actuals')).filter(
      (r) => (!year || Number(r.Year) === year) && (!month || Number(r.Month) === month)
    );
    rows.sort((a, b) => String(b.Date).localeCompare(String(a.Date)) || Number(b.ID) - Number(a.ID));
    res.json(rows);
  })
);

app.post(
  '/api/actuals',
  wrap(async (req, res) => {
    const b = req.body || {};
    const { types } = await db.readAttributes();
    const t = types.find((x) => x.type === b.type);
    if (!t) throw bad('Please pick a transaction type.');
    const row = await db.appendRow('Actuals', {
      ...dateParts(b.date),
      'Transaction Type': t.type,
      Category: t.category,
      'DR/CR': t.drcr,
      Description: (b.description || '').trim(),
      Amount: amountOf(b.amount),
      Bank: b.bank || '',
      Status: b.status || 'Fully Paid',
      Notes: (b.notes || '').trim(),
    });
    res.json(row);
  })
);

app.get(
  '/api/month',
  wrap(async (req, res) => {
    const year = Number(req.query.year);
    const month = Number(req.query.month);
    const [budget, actuals] = await Promise.all([db.readTab('Budget'), db.readTab('Actuals')]);
    res.json(calc.monthView(budget, actuals, year, month));
  })
);

app.get(
  '/api/year',
  wrap(async (req, res) => {
    const year = Number(req.query.year);
    const [budget, actuals] = await Promise.all([db.readTab('Budget'), db.readTab('Actuals')]);
    res.json(calc.yearView(budget, actuals, year));
  })
);

// Copy one year's budget into another year (e.g. 2027 -> 2028), only if the target year is empty.
app.post(
  '/api/budget/copy',
  wrap(async (req, res) => {
    const from = Number(req.body.from);
    const to = Number(req.body.to);
    if (!from || !to || from === to) throw bad('Pick two different years.');
    const budget = await db.readTab('Budget');
    if (budget.some((r) => Number(r.Year) === to)) throw bad(`${to} already has a budget.`);
    const rows = budget.filter((r) => Number(r.Year) === from).map((r) => ({ ...r, ID: undefined, Year: to }));
    if (!rows.length) throw bad(`${from} has no budget to copy.`);
    const n = await db.appendRows('Budget', rows);
    res.json({ copied: n });
  })
);

app.get(
  '/api/investments',
  wrap(async (req, res) => {
    const [config, tracker] = await Promise.all([db.readTab('Investments'), db.readTab('InvestTracker')]);
    res.json(calc.investView(config, tracker));
  })
);

app.post(
  '/api/invest',
  wrap(async (req, res) => {
    const b = req.body || {};
    if (!b.investType) throw bad('Please pick an investment type.');
    const units = b.units === '' || b.units == null ? '' : Number(b.units);
    const unitCost = b.unitCost === '' || b.unitCost == null ? '' : Number(b.unitCost);
    let amount = b.amount;
    if ((amount === '' || amount == null) && units && unitCost) amount = units * unitCost;
    const row = await db.appendRow('InvestTracker', {
      ...dateParts(b.date),
      'Investment Type': b.investType,
      'Instrument Name': (b.instrument || '').trim(),
      'Transaction Type': b.txnType || 'Buy',
      Units: units,
      'Unit Cost': unitCost,
      Amount: amountOf(amount),
      Notes: (b.notes || '').trim(),
      Bank: b.bank || '',
      'Linked Actual ID': '',
    });
    res.json(row);
  })
);

app.get(
  '/api/cashflow',
  wrap(async (req, res) => {
    const [cash, actuals] = await Promise.all([db.readTab('CashFlow'), db.readTab('Actuals')]);
    res.json(calc.cashView(cash, actuals));
  })
);

app.post(
  '/api/cashflow',
  wrap(async (req, res) => {
    const b = req.body || {};
    if (!b.account) throw bad('Please pick an account.');
    if (b.type === 'Transfer' && !b.toAccount) throw bad('Please pick the account the money went to.');
    const row = await db.appendRow('CashFlow', {
      ...dateParts(b.date),
      Account: b.account,
      'To Account': b.type === 'Transfer' ? b.toAccount : '',
      Amount: amountOf(b.amount),
      Type: b.type || 'Transfer',
      Notes: (b.notes || '').trim(),
    });
    res.json(row);
  })
);

const DELETABLE = { actuals: 'Actuals', invest: 'InvestTracker', cashflow: 'CashFlow' };
app.delete(
  '/api/:kind/:id',
  wrap(async (req, res) => {
    const tab = DELETABLE[req.params.kind];
    if (!tab) throw bad('Unknown item.');
    const ok = await db.deleteById(tab, req.params.id);
    res.json({ ok });
  })
);

// ---------- Start ----------
async function start() {
  if (!CLIENT_ID || !ALLOWED.length) console.warn('GOOGLE_CLIENT_ID or ALLOWED_EMAIL is missing: nobody can sign in.');
  try {
    const created = await db.ensureSetup();
    if (created.length) console.log('Created sheet tabs:', created.join(', '));
    else console.log('Google Sheet is ready.');
  } catch (e) {
    console.error('Could not open the Google Sheet. Check SHEET_ID and that the sheet is shared with the service account.');
    console.error(e.message);
  }
  app.listen(PORT, () => console.log(`Year Planner running on port ${PORT}`));
}

if (require.main === module) start();
module.exports = app;
