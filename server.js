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
app.use(express.static(path.join(__dirname, 'public'), { index: false }));
// Libraries used by the dashboard page, served from our own app (no outside CDN needed).
const nm = (p) => express.static(path.join(__dirname, 'node_modules', p), { maxAge: '7d' });
app.use('/vendor/bootstrap', nm('bootstrap/dist'));
app.use('/vendor/bootstrap-icons', nm('bootstrap-icons/font'));
app.use('/vendor/chart.js', nm('chart.js/dist'));
app.use('/vendor/xlsx', nm('xlsx/dist'));

// Pages: the full dashboard at "/", the phone quick-add at "/quick". Both need sign-in.
const signedIn = (req) => req.session && req.session.email && ALLOWED.includes(req.session.email);
const page = (file) => (req, res) =>
  signedIn(req) ? res.sendFile(path.join(__dirname, 'views', file)) : res.redirect('/login');
app.get('/', page('dashboard.html'));
app.get('/quick', page('quick.html'));
app.get('/login', (req, res) => res.sendFile(path.join(__dirname, 'views', 'login.html')));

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
  if (signedIn(req)) return next();
  res.status(401).json({ error: 'Please sign in.' });
});

const wrap = (fn) => (req, res) =>
  fn(req, res).catch((e) => {
    console.error(e);
    const x = db.explainError(e);
    res.status(500).json({ error: `${x.problem} ${x.fix}` });
  });




// ---------- API ----------
app.get('/api/me', (req, res) => res.json({ email: req.session.email, name: req.session.name }));

// Full dashboard API (same as the original Python app).
app.use('/api/loans', require('./lib/loan-routes'));
app.use('/api', require('./lib/routes'));

// Extra views used by the phone "Quick add" screen.
app.get(
  '/api/month',
  wrap(async (req, res) => {
    const [budget, actuals] = await Promise.all([db.readTab('Budget'), db.readTab('Actuals')]);
    res.json(calc.monthView(budget, actuals, Number(req.query.year), Number(req.query.month)));
  })
);
app.get(
  '/api/year',
  wrap(async (req, res) => {
    const [budget, actuals] = await Promise.all([db.readTab('Budget'), db.readTab('Actuals')]);
    res.json(calc.yearView(budget, actuals, Number(req.query.year)));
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
    const x = db.explainError(e);
    console.error('Could not open the Google Sheet:', x.problem, x.fix);
    console.error(e.message);
  }
  app.listen(PORT, () => console.log(`Year Planner running on port ${PORT}`));
}

if (require.main === module) start();
module.exports = app;
