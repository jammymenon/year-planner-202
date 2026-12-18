// Pure calculations on sheet rows (no Google calls), so they are easy to test.
const { isSavingsLoan, cashEffect } = require('./savings');
const num = (v) => Number(v) || 0;
const typeOrder = (t) => parseFloat(String(t)) || 999;
// Savings-loan entries are neither income nor expense, so they stay out of these views.
const active = (r) => String(r.Status || '').trim() !== 'Cancelled' && !isSavingsLoan(r);
const planned = (r) => !isSavingsLoan(r);
const isCR = (r) => String(r['DR/CR']).trim().toUpperCase() === 'CR';

function monthView(budget, actuals, year, month) {
  const lines = new Map();
  const line = (r) => {
    const key = String(r['Transaction Type']).trim();
    if (!lines.has(key))
      lines.set(key, {
        type: key,
        category: String(r.Category || '').trim(),
        drcr: String(r['DR/CR'] || '').trim(),
        budget: 0,
        actual: 0,
        items: 0,
      });
    return lines.get(key);
  };
  const inMonth = (r) => num(r.Year) === year && num(r.Month) === month;
  budget.filter((r) => inMonth(r) && planned(r)).forEach((r) => (line(r).budget += num(r.Amount)));
  actuals
    .filter((r) => inMonth(r) && active(r))
    .forEach((r) => {
      const l = line(r);
      l.actual += num(r.Amount);
      l.items += 1;
    });

  const list = [...lines.values()].sort((a, b) => typeOrder(a.type) - typeOrder(b.type));
  const sum = (cr, k) => list.filter((l) => (l.drcr === 'CR') === cr).reduce((s, l) => s + l[k], 0);
  const totals = {
    incomeBudget: sum(true, 'budget'),
    incomeActual: sum(true, 'actual'),
    outBudget: sum(false, 'budget'),
    outActual: sum(false, 'actual'),
  };
  // Borrowing from savings adds to what's left over; repaying it reduces it.
  const sav = (rows) => rows.filter(inMonth).reduce((s, r) => s + cashEffect(r), 0);
  totals.savingsBudget = sav(budget);
  totals.savingsActual = sav(actuals);
  totals.netBudget = totals.incomeBudget - totals.outBudget + totals.savingsBudget;
  totals.netActual = totals.incomeActual - totals.outActual + totals.savingsActual;

  const cats = {};
  list.forEach((l) => {
    const c = (cats[l.category || 'Other'] ||= { category: l.category || 'Other', budget: 0, actual: 0 });
    c.budget += l.budget;
    c.actual += l.actual;
  });
  return { year, month, lines: list, totals, categories: Object.values(cats) };
}

function yearView(budget, actuals, year) {
  const months = Array.from({ length: 12 }, (_, i) => ({
    month: i + 1,
    incomeBudget: 0,
    outBudget: 0,
    incomeActual: 0,
    outActual: 0,
    savingsBudget: 0,
    savingsActual: 0,
  }));
  budget
    .filter((r) => num(r.Year) === year && planned(r))
    .forEach((r) => {
      const m = months[num(r.Month) - 1];
      if (m) m[isCR(r) ? 'incomeBudget' : 'outBudget'] += num(r.Amount);
    });
  actuals
    .filter((r) => num(r.Year) === year && active(r))
    .forEach((r) => {
      const m = months[num(r.Month) - 1];
      if (m) m[isCR(r) ? 'incomeActual' : 'outActual'] += num(r.Amount);
    });
  const addSav = (rows, k) =>
    rows
      .filter((r) => num(r.Year) === year)
      .forEach((r) => {
        const m = months[num(r.Month) - 1];
        if (m) m[k] += cashEffect(r);
      });
  addSav(budget, 'savingsBudget');
  addSav(actuals, 'savingsActual');
  return { year, months };
}

function futureValue(opening, monthly, annualPct, years) {
  const n = Math.round(num(years) * 12);
  const r = num(annualPct) / 100 / 12;
  if (!n) return num(opening);
  if (!r) return num(opening) + num(monthly) * n;
  const g = Math.pow(1 + r, n);
  return num(opening) * g + num(monthly) * ((g - 1) / r);
}

function investView(config, tracker) {
  const types = config
    .filter((c) => c['Investment Type'])
    .map((c) => {
      const name = String(c['Investment Type']).trim();
      const rows = tracker.filter((t) => String(t['Investment Type']).trim() === name);
      const tracked = rows.reduce(
        (s, t) => s + (String(t['Transaction Type']).trim() === 'Sell' ? -1 : 1) * num(t.Amount),
        0
      );
      const opening = num(c['Opening Balance']);
      const monthly = num(c['Monthly Contribution']);
      const rate = num(c['Annual Return %']);
      const years = num(c['Duration (Years)']);
      return {
        name,
        opening,
        monthly,
        rate,
        years,
        tracked,
        entries: rows.length,
        projected: Math.round(futureValue(opening, monthly, rate, years)),
      };
    });
  const recent = [...tracker]
    .sort((a, b) => String(b.Date).localeCompare(String(a.Date)) || num(b.ID) - num(a.ID))
    .slice(0, 50);
  const total = types.reduce(
    (s, t) => ({ opening: s.opening + t.opening, monthly: s.monthly + t.monthly, tracked: s.tracked + t.tracked }),
    { opening: 0, monthly: 0, tracked: 0 }
  );
  return { types, total, recent };
}

// Balance per account = cash-flow entries + "Fully Paid" actuals for that bank.
function cashView(cash, actuals) {
  const bal = {};
  const add = (acc, amt) => {
    acc = String(acc || '').trim();
    if (!acc) return;
    bal[acc] = (bal[acc] || 0) + amt;
  };
  cash.forEach((c) => {
    const amt = num(c.Amount);
    const type = String(c.Type).trim();
    if (type === 'Transfer') {
      add(c.Account, -amt);
      add(c['To Account'], amt);
    } else if (type === 'Adjustment Out') add(c.Account, -amt);
    else add(c.Account, amt); // Opening Balance, Adjustment In
  });
  actuals
    .filter((r) => String(r.Status || '').trim() === 'Fully Paid')
    .forEach((r) => add(r.Bank, isCR(r) ? num(r.Amount) : -num(r.Amount)));
  const balances = Object.entries(bal)
    .map(([account, balance]) => ({ account, balance: Math.round(balance * 100) / 100 }))
    .sort((a, b) => a.account.localeCompare(b.account));
  const recent = [...cash]
    .sort((a, b) => String(b.Date).localeCompare(String(a.Date)) || num(b.ID) - num(a.ID))
    .slice(0, 50);
  return { balances, recent };
}

module.exports = { monthView, yearView, investView, cashView, futureValue };
