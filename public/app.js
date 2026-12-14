/* Year Planner front end (plain JavaScript, no build step). */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const money = (n) => inr.format(Math.round(Number(n) || 0));
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const today = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};

const state = { meta: null, year: new Date().getFullYear(), month: new Date().getMonth() + 1, view: 'add' };

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
  });
  if (res.status === 401) {
    showLogin();
    throw new Error('Please sign in.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}

function toast(msg, isErr) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (isErr ? ' err' : '');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.add('hidden'), 2500);
}

function options(sel, items, { blank } = {}) {
  sel.innerHTML = (blank ? `<option value="">${esc(blank)}</option>` : '') +
    items.map((i) => (typeof i === 'string' ? `<option>${esc(i)}</option>` : `<option value="${esc(i.value)}">${esc(i.label)}</option>`)).join('');
}

// ---------- Sign in ----------
async function showLogin() {
  $('#app').classList.add('hidden');
  $('#login').classList.remove('hidden');
  const { clientId } = await fetch('/api/public-config').then((r) => r.json());
  if (!clientId) {
    $('#login-msg').textContent = 'Google sign-in is not set up yet (GOOGLE_CLIENT_ID missing).';
    return;
  }
  const init = () => {
    google.accounts.id.initialize({ client_id: clientId, callback: onCredential, auto_select: true });
    google.accounts.id.renderButton($('#gbtn'), { theme: 'filled_blue', size: 'large', shape: 'pill', text: 'signin_with' });
    google.accounts.id.prompt();
  };
  if (window.google?.accounts?.id) init();
  else window.addEventListener('load', init, { once: true });
}

async function onCredential(resp) {
  $('#login-msg').textContent = '';
  try {
    const r = await fetch('/auth/google', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential: resp.credential }),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error);
    startApp();
  } catch (e) {
    $('#login-msg').textContent = e.message || 'Sign-in failed.';
  }
}

$('#logout').addEventListener('click', async () => {
  await fetch('/auth/logout', { method: 'POST' });
  window.google?.accounts?.id?.disableAutoSelect();
  showLogin();
});

// ---------- Navigation ----------
const TITLES = { add: 'Add expense', month: 'Monthly view', invest: 'Investments', cash: 'Cash flow' };
function go(view) {
  state.view = view;
  $$('.view').forEach((v) => v.classList.toggle('hidden', v.id !== 'view-' + view));
  $$('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  $('#title').textContent = TITLES[view];
  refresh();
}
$$('.tabs button').forEach((b) => b.addEventListener('click', () => go(b.dataset.view)));

function refresh() {
  const run = { add: loadAddList, month: loadMonth, invest: loadInvest, cash: loadCash }[state.view];
  run().catch((e) => toast(e.message, true));
}

// ---------- Setup forms ----------
function fillForms() {
  const m = state.meta;
  const byCat = {};
  m.types.forEach((t) => (byCat[t.category || 'Other'] ||= []).push(t));
  // Expenses first, since they are entered most often.
  const order = Object.keys(byCat).sort((a, b) => (a === 'Expense' ? -1 : b === 'Expense' ? 1 : a.localeCompare(b)));
  $('#f-add [name=type]').innerHTML =
    '<option value="">Choose…</option>' +
    order
      .map((c) => `<optgroup label="${esc(c)}">${byCat[c].map((t) => `<option value="${esc(t.type)}">${esc(t.type.replace(/^\d+\.\s*/, ''))}${t.drcr === 'CR' ? ' (in)' : ''}</option>`).join('')}</optgroup>`)
      .join('');
  options($('#f-add [name=bank]'), m.banks, { blank: '—' });
  options($('#f-add [name=status]'), m.statuses);
  $('#f-add [name=status]').value = m.statuses.includes('Fully Paid') ? 'Fully Paid' : m.statuses[0];

  options($('#f-invest [name=investType]'), m.investTypes);
  options($('#f-invest [name=txnType]'), m.investTxnTypes);
  options($('#f-invest [name=bank]'), m.banks, { blank: '—' });

  options($('#f-cash [name=type]'), m.cashTypes);
  $('#f-cash [name=type]').value = 'Transfer';
  options($('#f-cash [name=account]'), m.banks);
  options($('#f-cash [name=toAccount]'), m.banks, { blank: '—' });

  $$('input[type=date]').forEach((i) => (i.value = today()));

  // Remember last bank used.
  const lastBank = localStorage.getItem('lastBank');
  if (lastBank) $('#f-add [name=bank]').value = lastBank;
}

$('#f-cash [name=type]').addEventListener('change', (e) => {
  $('.to-acc').classList.toggle('hidden', e.target.value !== 'Transfer');
});

function formData(form) {
  return Object.fromEntries(new FormData(form).entries());
}

async function submit(form, path, after) {
  const btn = $('button[type=submit]', form);
  btn.disabled = true;
  try {
    await api(path, { method: 'POST', body: formData(form) });
    after?.();
    toast('Saved ✓');
    refresh();
  } catch (e) {
    toast(e.message, true);
  } finally {
    btn.disabled = false;
  }
}

$('#f-add').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target;
  localStorage.setItem('lastBank', f.bank.value);
  submit(f, '/api/actuals', () => {
    f.amount.value = '';
    f.description.value = '';
    f.notes.value = '';
    f.amount.focus();
  });
});
$('#f-invest').addEventListener('submit', (e) => {
  e.preventDefault();
  submit(e.target, '/api/invest', () => ['instrument', 'units', 'unitCost', 'amount', 'notes'].forEach((n) => (e.target[n].value = '')));
});
$('#f-cash').addEventListener('submit', (e) => {
  e.preventDefault();
  submit(e.target, '/api/cashflow', () => ['amount', 'notes'].forEach((n) => (e.target[n].value = '')));
});

async function del(kind, id) {
  if (!confirm('Delete this entry?')) return;
  try {
    await api(`/api/${kind}/${id}`, { method: 'DELETE' });
    toast('Deleted');
    refresh();
  } catch (e) {
    toast(e.message, true);
  }
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-del]');
  if (b) del(b.dataset.del, b.dataset.id);
});

const delBtn = (kind, id) => `<button class="x" data-del="${kind}" data-id="${esc(id)}" aria-label="Delete">×</button>`;

// ---------- Add view ----------
async function loadAddList() {
  const now = new Date();
  const rows = await api(`/api/actuals?year=${now.getFullYear()}&month=${now.getMonth() + 1}`);
  $('#add-list').innerHTML = rows.length
    ? rows
        .map(
          (r) => `<li>
          <div class="grow"><div>${esc(String(r['Transaction Type']).replace(/^\d+\.\s*/, ''))}</div>
          <small>${esc(r.Date)} · ${esc(r.Bank || '')}${r.Description ? ' · ' + esc(r.Description) : ''}${r.Status && r.Status !== 'Fully Paid' ? ' · ' + esc(r.Status) : ''}</small></div>
          <div class="amt ${r['DR/CR'] === 'CR' ? 'pos' : ''}">${r['DR/CR'] === 'CR' ? '+' : ''}${money(r.Amount)}</div>${delBtn('actuals', r.ID)}</li>`
        )
        .join('')
    : '<li class="empty">Nothing yet this month.</li>';
}

// ---------- Month view ----------
$$('.month-nav button').forEach((b) =>
  b.addEventListener('click', () => {
    let m = state.month + Number(b.dataset.step);
    if (m < 1) (m = 12), state.year--;
    if (m > 12) (m = 1), state.year++;
    state.month = m;
    loadMonth().catch((e) => toast(e.message, true));
  })
);

$('#copy-btn').addEventListener('click', async () => {
  const btn = $('#copy-btn');
  btn.disabled = true;
  try {
    const r = await api('/api/budget/copy', { method: 'POST', body: { from: state.year - 1, to: state.year } });
    toast(`Copied ${r.copied} budget lines ✓`);
    await loadMonth();
  } catch (e) {
    toast(e.message, true);
  } finally {
    btn.disabled = false;
  }
});

async function loadMonth() {
  $('#month-label').textContent = `${MONTHS[state.month - 1]} ${state.year}`;
  const [m, y] = await Promise.all([
    api(`/api/month?year=${state.year}&month=${state.month}`),
    api(`/api/year?year=${state.year}`),
  ]);
  const hasBudget = y.months.some((r) => r.incomeBudget || r.outBudget);
  $('#copy-budget').classList.toggle('hidden', hasBudget);
  if (!hasBudget) {
    $('#copy-text').textContent = `There's no budget for ${state.year} yet. Copy last year's budget to start, then edit amounts in the Google Sheet.`;
    $('#copy-btn').textContent = `Copy ${state.year - 1} budget into ${state.year}`;
  }
  const t = m.totals;
  const tile = (label, actual, budget, good) =>
    `<div class="tile"><small>${label}</small><b class="${good ? 'pos' : 'neg'}">${money(actual)}</b><small>Budget ${money(budget)}</small></div>`;
  $('#month-totals').innerHTML =
    tile('Income', t.incomeActual, t.incomeBudget, true) +
    tile('Spent', t.outActual, t.outBudget, t.outActual <= t.outBudget) +
    tile('Left over', t.netActual, t.netBudget, t.netActual >= 0);

  $('#month-lines').innerHTML = m.lines.length
    ? m.lines
        .map((l) => {
          const pct = l.budget ? Math.min(100, (l.actual / l.budget) * 100) : l.actual ? 100 : 0;
          const over = l.drcr !== 'CR' && l.actual > l.budget;
          return `<li><div class="grow">
            <div class="line-top"><span>${esc(l.type.replace(/^\d+\.\s*/, ''))}</span><span class="${over ? 'neg' : ''}">${money(l.actual)} <small>/ ${money(l.budget)}</small></span></div>
            <div class="bar"><i class="${over ? 'over' : l.drcr === 'CR' ? 'in' : ''}" style="width:${pct}%"></i></div>
          </div></li>`;
        })
        .join('')
    : '<li class="empty">No budget or entries for this month.</li>';

  $('#year-table').innerHTML =
    '<thead><tr><th>Month</th><th>In (B)</th><th>In (A)</th><th>Out (B)</th><th>Out (A)</th></tr></thead><tbody>' +
    y.months
      .map(
        (r) =>
          `<tr class="${r.month === state.month ? 'cur' : ''}"><td>${MONTHS[r.month - 1]}</td><td>${money(r.incomeBudget)}</td><td>${money(r.incomeActual)}</td><td>${money(r.outBudget)}</td><td class="${r.outActual > r.outBudget ? 'neg' : ''}">${money(r.outActual)}</td></tr>`
      )
      .join('') +
    '</tbody>';
}

// ---------- Invest view ----------
async function loadInvest() {
  const v = await api('/api/investments');
  $('#invest-cards').innerHTML =
    `<div class="tiles">
      <div class="tile"><small>Starting balance</small><b>${money(v.total.opening)}</b></div>
      <div class="tile"><small>Monthly SIPs</small><b>${money(v.total.monthly)}</b></div>
      <div class="tile"><small>Tracked this year</small><b>${money(v.total.tracked)}</b></div>
    </div>` +
    v.types
      .map(
        (t) => `<div class="card inv">
        <div class="line-top"><b>${esc(t.name)}</b><span>${money(t.opening + t.tracked)}</span></div>
        <small>Start ${money(t.opening)} · ${money(t.monthly)}/month · ${t.rate}% p.a.</small>
        <small>Tracked: ${money(t.tracked)} (${t.entries} entries)</small>
        <small>Projected in ${t.years} yrs: <b>${money(t.projected)}</b></small>
      </div>`
      )
      .join('');
  $('#invest-list').innerHTML = v.recent.length
    ? v.recent
        .map(
          (r) => `<li><div class="grow"><div>${esc(r['Investment Type'])} · ${esc(r['Transaction Type'])}</div>
          <small>${esc(r.Date)}${r['Instrument Name'] ? ' · ' + esc(r['Instrument Name']) : ''}${r.Units ? ' · ' + esc(r.Units) + ' units' : ''}</small></div>
          <div class="amt ${r['Transaction Type'] === 'Sell' ? 'pos' : ''}">${money(r.Amount)}</div>${delBtn('invest', r.ID)}</li>`
        )
        .join('')
    : '<li class="empty">No investment entries yet.</li>';
}

// ---------- Cash view ----------
async function loadCash() {
  const v = await api('/api/cashflow');
  $('#cash-bal').innerHTML = v.balances.length
    ? v.balances.map((b) => `<li><div class="grow">${esc(b.account)}</div><div class="amt ${b.balance < 0 ? 'neg' : 'pos'}">${money(b.balance)}</div></li>`).join('')
    : '<li class="empty">Add an opening balance for each account to start.</li>';
  $('#cash-list').innerHTML = v.recent.length
    ? v.recent
        .map(
          (r) => `<li><div class="grow"><div>${esc(r.Type)}: ${esc(r.Account)}${r['To Account'] ? ' → ' + esc(r['To Account']) : ''}</div>
          <small>${esc(r.Date)}${r.Notes ? ' · ' + esc(r.Notes) : ''}</small></div>
          <div class="amt">${money(r.Amount)}</div>${delBtn('cashflow', r.ID)}</li>`
        )
        .join('')
    : '<li class="empty">No cash-flow entries yet.</li>';
}

// ---------- Start ----------
async function startApp() {
  try {
    await api('/api/me');
  } catch {
    return; // showLogin already called
  }
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  try {
    state.meta = await api('/api/meta');
    fillForms();
  } catch (e) {
    toast(e.message, true);
  }
  go(state.view);
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
startApp();
