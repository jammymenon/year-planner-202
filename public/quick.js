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
    location.href = '/login';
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

// ---------- Navigation ----------
const TITLES = { add: 'Add expense', month: 'Monthly view' };
function go(view) {
  state.view = view;
  $$('.view').forEach((v) => v.classList.toggle('hidden', v.id !== 'view-' + view));
  $$('.tabs button[data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  $('#title').textContent = TITLES[view];
  refresh();
}
$$('.tabs button[data-view]').forEach((b) => b.addEventListener('click', () => go(b.dataset.view)));

function refresh() {
  const run = { add: loadAddList, month: loadMonth }[state.view];
  run().catch((e) => toast(e.message, true));
}

// ---------- Setup forms ----------
function fillForms() {
  const m = state.meta;
  const byCat = {};
  m.transaction_types.forEach((t) => (byCat[t.category || 'Other'] ||= []).push(t));
  // Expenses first, since they are entered most often.
  const order = Object.keys(byCat).sort((a, b) => (a === 'Expense' ? -1 : b === 'Expense' ? 1 : a.localeCompare(b)));
  $('#f-add [name=transaction_type]').innerHTML =
    '<option value="">Choose…</option>' +
    order
      .map((c) => `<optgroup label="${esc(c)}">${byCat[c].map((t) => `<option value="${esc(t.name)}">${esc(t.name.replace(/^\d+\.\s*/, ''))}${t.dr_cr === 'CR' ? ' (in)' : ''}</option>`).join('')}</optgroup>`)
      .join('');
  options($('#f-add [name=bank]'), m.banks, { blank: '—' });
  options($('#f-add [name=status]'), m.statuses);
  $('#f-add [name=status]').value = m.statuses.includes('Fully Paid') ? 'Fully Paid' : m.statuses[0];
  $$('input[type=date]').forEach((i) => (i.value = today()));
  const lastBank = localStorage.getItem('lastBank');
  if (lastBank) $('#f-add [name=bank]').value = lastBank;
}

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
  rows.sort((a, b) => String(b.Date).localeCompare(String(a.Date)) || Number(b.ID) - Number(a.ID));
  state.addRows = rows;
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
  const [m, y, sl] = await Promise.all([
    api(`/api/month?year=${state.year}&month=${state.month}`),
    api(`/api/year?year=${state.year}`),
    api(`/api/savings-loan?year=${state.year}`).catch(() => null),
  ]);
  state.data = { m, y, sl };
  renderSavings(sl);
  const hasBudget = y.months.some((r) => r.incomeBudget || r.outBudget);
  $('#copy-budget').classList.toggle('hidden', hasBudget);
  if (!hasBudget) {
    $('#copy-text').textContent = `There's no budget for ${state.year} yet. Copy last year's budget to start, then edit amounts in the Google Sheet.`;
    $('#copy-btn').textContent = `Copy ${state.year - 1} budget into ${state.year}`;
  }
  const t = m.totals;
  const tile = (label, actual, budget, good, note = '') =>
    `<div class="tile"><small>${label}</small><b class="${good ? 'pos' : 'neg'}">${money(actual)}</b><small>Budget ${money(budget)}</small>${note}</div>`;
  // Borrowing from / repaying savings changes what's left over (not income or spend).
  const sv = t.savingsActual || 0;
  const svNote = sv || t.savingsBudget
    ? `<small style="display:block">Savings loan ${sv > 0 ? '+' : ''}${money(sv)}</small>`
    : '';
  $('#month-totals').innerHTML =
    tile('Income', t.incomeActual, t.incomeBudget, true) +
    tile('Spent', t.outActual, t.outBudget, t.outActual <= t.outBudget) +
    tile('Left over', t.netActual, t.netBudget, t.netActual >= 0, svNote);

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

// Savings treated as a loan to yourself: what you owe it and what's left, for the month shown.
function renderSavings(sl) {
  const box = $('#savings');
  box.classList.toggle('hidden', !sl || !sl.hasData);
  if (!sl || !sl.hasData) return;
  const r = sl.months[state.month - 1];
  $('#savings-tiles').innerHTML =
    `<div class="tile"><small>Borrowed</small><b class="neg">${money(r.borrowed)}</b><small>${state.year}: ${money(sl.borrowed)}</small></div>` +
    `<div class="tile"><small>Repaid</small><b class="pos">${money(r.repaid)}</b><small>${state.year}: ${money(sl.repaid)}</small></div>` +
    `<div class="tile"><small>You owe</small><b class="${r.closingOwed > 0 ? 'neg' : 'pos'}">${money(r.closingOwed)}</b><small>Fund ${money(r.closingFund)}</small></div>`;
}

// ---------- Download Excel (what the current screen shows) ----------
$('#xl-btn').addEventListener('click', () => {
  if (!window.XLSX) return toast('Excel tool is still loading, try again.', true);
  const wb = XLSX.utils.book_new();
  const add = (name, aoa) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), name);
  const day = new Date().toISOString().slice(0, 10);
  if (state.view === 'add') {
    const now = new Date();
    const cols = ['ID', 'Date', 'Transaction Type', 'Category', 'DR/CR', 'Description', 'Amount', 'Bank', 'Status', 'Notes'];
    add('Entries', [cols, ...(state.addRows || []).map((r) => cols.map((c) => (c === 'Amount' ? Number(r[c]) || 0 : r[c] ?? '')))]);
    XLSX.writeFile(wb, `Entries_${MONTHS[now.getMonth()]}-${now.getFullYear()}_${day}.xlsx`);
    return;
  }
  const d = state.data;
  if (!d) return toast('Nothing to download yet.', true);
  const t = d.m.totals;
  add('Month', [
    ['', 'Actual', 'Budget'],
    ['Income', t.incomeActual, t.incomeBudget],
    ['Spent', t.outActual, t.outBudget],
    ['Savings loan (borrowed − repaid)', t.savingsActual || 0, t.savingsBudget || 0],
    ['Left over', t.netActual, t.netBudget],
    [],
    ['Transaction Type', 'Category', 'DR/CR', 'Actual', 'Budget', 'Entries'],
    ...d.m.lines.map((l) => [l.type, l.category, l.drcr, l.actual, l.budget, l.items]),
  ]);
  add('Year', [
    ['Month', 'In (B)', 'In (A)', 'Out (B)', 'Out (A)', 'Savings loan (B)', 'Savings loan (A)', 'Left over (B)', 'Left over (A)'],
    ...d.y.months.map((r) => [MONTHS[r.month - 1], r.incomeBudget, r.incomeActual, r.outBudget, r.outActual,
      r.savingsBudget || 0, r.savingsActual || 0,
      r.incomeBudget - r.outBudget + (r.savingsBudget || 0), r.incomeActual - r.outActual + (r.savingsActual || 0)]),
  ]);
  if (d.sl && d.sl.hasData)
    add('Savings loan', [['Month', 'Opening fund', 'Borrowed', 'Repaid', 'Closing fund', 'You owe'],
      ...d.sl.months.map((r) => [MONTHS[r.month - 1], r.openingFund, r.borrowed, r.repaid, r.closingFund, r.closingOwed])]);
  XLSX.writeFile(wb, `Month_${MONTHS[state.month - 1]}-${state.year}_${day}.xlsx`);
});

// ---------- Start ----------
async function startApp() {
  try {
    state.meta = await api('/api/attributes');
    fillForms();
  } catch (e) {
    toast(e.message, true);
  }
  go(state.view);
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
startApp();
