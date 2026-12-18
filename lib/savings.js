// "Savings Loan": savings treated as a loan account to yourself.
// Borrowing from savings fills a month's shortfall (not income); repaying it is not an expense.
// Pure functions, no Google calls.
const num = (v) => Number(v) || 0;

const CATEGORY = 'Savings Loan';

// Transaction types added to the Attributes tab (name without number, DR/CR).
const TYPES = [
  { kind: 'borrow', name: 'Borrow from Savings', dr_cr: 'CR' },
  { kind: 'repay', name: 'Repay Savings', dr_cr: 'DR' },
  { kind: 'opening', name: 'Savings Opening Balance', dr_cr: '' },
  { kind: 'owedOpening', name: 'Savings Opening Owed', dr_cr: '' },
];

// Which savings-loan action a transaction type is, or null. Ignores the "12. " number prefix.
function kindOf(typeName) {
  const n = String(typeName || '')
    .replace(/^\s*\d+(\.\d+)?\.?\s*/, '')
    .trim()
    .toLowerCase();
  if (n === 'borrow from savings') return 'borrow';
  if (n === 'repay savings') return 'repay';
  if (n === 'savings opening balance') return 'opening';
  if (n === 'savings opening owed') return 'owedOpening';
  return null;
}

const isSavingsLoan = (r) =>
  String(r.Category || r.category || '').trim() === CATEGORY ||
  !!kindOf(r['Transaction Type'] ?? r.transaction_type ?? r.type);

// Effect on money left over (disposable income): borrowing from savings adds cash to that
// month, repaying uses it up. Other rows and cancelled actuals have no effect.
function cashEffect(r) {
  if (String(r.Status || '').trim() === 'Cancelled') return 0;
  const k = kindOf(r['Transaction Type']);
  if (k === 'borrow') return num(r.Amount);
  if (k === 'repay') return -num(r.Amount);
  return 0;
}

// Totals of borrow and repay in a set of rows.
function totals(rows) {
  const t = { borrowed: 0, repaid: 0 };
  rows.forEach((r) => {
    const e = cashEffect(r);
    if (e > 0) t.borrowed += e;
    else if (e < 0) t.repaid -= e;
  });
  t.net = t.borrowed - t.repaid;
  return t;
}

// Year summary. An "opening" entry sets the fund balance (and "opening owed" sets what you owe)
// as at its date; borrow/repay move them. Each year starts from the previous year's closing.
function savingsView(actuals, year) {
  year = num(year);
  const events = actuals
    .filter((r) => String(r.Status || '').trim() !== 'Cancelled')
    .map((r) => ({ r, kind: kindOf(r['Transaction Type']) }))
    .filter((e) => e.kind && num(e.r.Year))
    .sort(
      (a, b) =>
        num(a.r.Year) - num(b.r.Year) ||
        num(a.r.Month) - num(b.r.Month) ||
        String(a.r.Date || '').localeCompare(String(b.r.Date || '')) ||
        num(a.r.ID) - num(b.r.ID)
    );

  const st = { fund: 0, owed: 0 };
  const apply = (kind, amt) => {
    if (kind === 'opening') st.fund = amt;
    else if (kind === 'owedOpening') st.owed = amt;
    else if (kind === 'borrow') (st.fund -= amt), (st.owed += amt);
    else if (kind === 'repay') (st.fund += amt), (st.owed -= amt);
  };
  const isOpening = (k) => k === 'opening' || k === 'owedOpening';

  events.filter((e) => num(e.r.Year) < year).forEach((e) => apply(e.kind, num(e.r.Amount)));
  const carried = { fund: st.fund, owed: st.owed };
  const inYear = events.filter((e) => num(e.r.Year) === year);

  const months = [];
  for (let m = 1; m <= 12; m++) {
    const ev = inYear.filter((e) => num(e.r.Month) === m);
    // Opening entries set the starting point for their month.
    ev.filter((e) => isOpening(e.kind)).forEach((e) => apply(e.kind, num(e.r.Amount)));
    const row = { month: m, openingFund: st.fund, openingOwed: st.owed, borrowed: 0, repaid: 0 };
    ev.filter((e) => !isOpening(e.kind)).forEach((e) => {
      const amt = num(e.r.Amount);
      row[e.kind === 'borrow' ? 'borrowed' : 'repaid'] += amt;
      apply(e.kind, amt);
    });
    row.closingFund = st.fund;
    row.closingOwed = st.owed;
    months.push(row);
  }

  const sum = (k) => months.reduce((s, x) => s + x[k], 0);
  const entries = inYear
    .map(({ r, kind }) => ({
      id: r.ID,
      date: r.Date,
      month: num(r.Month),
      kind,
      type: r['Transaction Type'],
      amount: num(r.Amount),
      bank: r.Bank || '',
      description: r.Description || '',
      status: r.Status || '',
    }))
    .reverse();

  return {
    year,
    carriedFromPrevious: carried,
    openingFund: months[0].openingFund,
    openingOwed: months[0].openingOwed,
    borrowed: sum('borrowed'),
    repaid: sum('repaid'),
    closingFund: st.fund,
    closingOwed: st.owed,
    months,
    entries,
    hasData: events.some((e) => num(e.r.Year) <= year),
  };
}

module.exports = { CATEGORY, TYPES, kindOf, isSavingsLoan, savingsView, cashEffect, totals };
