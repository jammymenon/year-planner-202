// "Ongoing Loans": EMI schedules, payments and what-if changes. Pure functions, no Google calls.
const num = (v) => Number(v) || 0;
const r2 = (v) => Math.round((v + Number.EPSILON) * 100) / 100;
const MAX_MONTHS = 600;

// A problem the user can fix; the message is shown in the app.
function problem(msg) {
  const e = new Error(msg);
  e.status = 400;
  e.publicMessage = msg;
  return e;
}

// Today's date in India (the server's own clock is UTC).
const todayIso = (date = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(date);

// Same day n months later; the 31st becomes the month's last day.
function addMonths(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const last = new Date(Date.UTC(y, m + n, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
}

function calcEmi(principal, annualRate, months) {
  const r = annualRate / 1200;
  if (!r) return r2(principal / months);
  const f = (1 + r) ** months;
  return r2((principal * r * f) / (f - 1));
}

// How many EMIs it takes to repay a balance.
function monthsFor(balance, emi, annualRate) {
  const r = annualRate / 1200;
  if (!r) return Math.ceil(balance / emi);
  if (emi <= balance * r) throw problem('This EMI does not cover the monthly interest, so the loan would never end.');
  const n = Math.ceil(Math.log(emi / (emi - balance * r)) / Math.log(1 + r));
  if (n > MAX_MONTHS) throw problem('With this EMI the loan would take more than 50 years.');
  return n;
}

// EMI number n is due n months after the start date. The last EMI clears whatever is left.
function schedule({ balance, rate, emi, months, start, from = 1 }) {
  const rows = [];
  let open = r2(balance);
  for (let i = 1; i <= months && open > 0; i++) {
    const interest = r2((open * rate) / 1200);
    let principal = r2(emi - interest);
    if (principal >= open || i === months) principal = open;
    const close = r2(open - principal);
    const no = from + i - 1;
    rows.push({
      no, due: addMonths(start, no), opening: open, rate, emi: r2(principal + interest),
      principal, interest, closing: close, status: 'Pending', paidOn: '', notes: '',
    });
    open = close;
  }
  return rows;
}

// ── Sheet rows <-> app objects ───────────────────────────────────────────────
const text = (v) => String(v ?? '').trim();

const fromLoanRow = (r) => ({
  id: r.ID,
  lender: text(r.Lender),
  type: text(r['Loan Type']) || 'Other',
  account: text(r['Account Number']),
  principal: num(r['Principal Amount']),
  rate: r['Interest Rate (%)'] == null ? '' : num(r['Interest Rate (%)']),
  rateType: text(r['Rate Type']) || 'Fixed',
  emi: num(r['EMI Amount']),
  start: text(r['Start Date']),
  tenure: num(r['Tenure (Months)']),
  notes: text(r.Notes),
  changes: text(r.Changes),
});

const toLoanRow = (l) => ({
  Lender: l.lender, 'Loan Type': l.type, 'Account Number': l.account, 'Principal Amount': l.principal,
  'Interest Rate (%)': l.rate, 'Rate Type': l.rateType, 'EMI Amount': l.emi, 'Start Date': l.start,
  'Tenure (Months)': l.tenure, Notes: l.notes,
});

const fromEmiRow = (r) => ({
  id: r.ID, loanId: r['Loan ID'], no: num(r['EMI #']), due: text(r['Due Date']), opening: num(r['Opening Balance']),
  rate: num(r['Rate (%)']), emi: num(r['EMI Amount']), principal: num(r.Principal), interest: num(r.Interest),
  closing: num(r['Closing Balance']), status: text(r.Status) || 'Pending', paidOn: text(r['Paid On']), notes: text(r.Notes),
});

const toEmiRow = (loanId, e) => ({
  'Loan ID': loanId, 'EMI #': e.no, 'Due Date': e.due, 'Opening Balance': e.opening, 'Rate (%)': e.rate,
  'EMI Amount': e.emi, Principal: e.principal, Interest: e.interest, 'Closing Balance': e.closing,
  Status: e.status, 'Paid On': e.paidOn, Notes: e.notes,
});

// ── Views ────────────────────────────────────────────────────────────────────
const isPaid = (e) => e.status === 'Paid';

// Where a loan stands now. After a change, the rate and EMI come from the next unpaid EMI.
function loanView(loan, emis, today = todayIso()) {
  const unpaid = emis.filter((e) => !isPaid(e));
  const next = unpaid[0];
  const last = emis[emis.length - 1];
  return {
    ...loan,
    rate: next ? next.rate : loan.rate,
    emi: next ? next.emi : 0,
    outstanding: next ? next.opening : 0,
    paid: emis.length - unpaid.length,
    left: unpaid.length,
    total: emis.length,
    percent: unpaid.length ? Math.floor(((emis.length - unpaid.length) / emis.length) * 100) : 100,
    nextDue: next ? next.due : '',
    lastDue: last ? last.due : '',
    interestLeft: r2(unpaid.reduce((s, e) => s + e.interest, 0)),
    overdue: unpaid.filter((e) => e.due < today).length,
    // Original terms can only be edited while nothing has been paid or changed.
    termsLocked: unpaid.length < emis.length || !!loan.changes,
  };
}

// Checks what was typed in the add/edit form.
function parseLoan(d) {
  const positive = (v, msg) => {
    const n = Number(v);
    if (!isFinite(n) || n <= 0) throw problem(msg);
    return n;
  };
  const loan = {
    lender: text(d.lender).slice(0, 100),
    type: text(d.type).slice(0, 40),
    account: text(d.account).slice(0, 60),
    rateType: d.rateType === 'Floating' ? 'Floating' : 'Fixed',
    notes: text(d.notes).slice(0, 300),
    start: text(d.start),
  };
  if (!loan.lender) throw problem('Please enter the lender name.');
  if (!loan.type) throw problem('Please pick a loan type.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(loan.start) || isNaN(new Date(loan.start))) throw problem('Please pick the loan start date.');
  loan.principal = r2(positive(d.principal, 'Please enter the principal amount.'));
  loan.rate = Number(d.rate);
  if (text(d.rate) === '' || !(loan.rate >= 0 && loan.rate <= 100)) throw problem('Please enter a valid interest rate.');
  loan.tenure = Number(d.tenure);
  if (!Number.isInteger(loan.tenure) || loan.tenure < 1 || loan.tenure > MAX_MONTHS)
    throw problem(`Please enter the tenure in months (1 to ${MAX_MONTHS}).`);
  loan.emi = text(d.emi) && Number(d.emi) !== 0 ? r2(positive(d.emi, 'Please enter a valid EMI.')) : calcEmi(loan.principal, loan.rate, loan.tenure);
  if (loan.emi <= (loan.principal * loan.rate) / 1200) throw problem('This EMI does not cover the monthly interest.');
  return loan;
}

const firstSchedule = (l) => schedule({ balance: l.principal, rate: l.rate, emi: l.emi, months: l.tenure, start: l.start });

// ── What-if ──────────────────────────────────────────────────────────────────
// d: { type: 'part' | 'emi' | 'rate', value, mode: 'tenure' | 'emi', from: EMI number }
// Returns the comparison, plus the new EMI rows from that EMI onwards.
function whatIf(loan, emis, d) {
  const from = Number(d.from);
  const old = emis.filter((e) => e.no >= from);
  const first = old[0];
  if (!first) throw problem('There is no unpaid EMI on or after that date.');
  if (old.some(isPaid)) throw problem('An EMI on or after that date is already marked paid. Pick a later date.');
  const value = Number(d.value);
  if (!isFinite(value) || value <= 0) throw problem('Please enter a valid value.');

  let balance = first.opening;
  let { rate, emi } = first;
  let months = old.length;
  if (d.type === 'part') {
    if (value > balance) throw problem('The part payment is more than the outstanding balance on that date.');
    balance = r2(balance - value);
    if (balance > 0) {
      if (d.mode === 'emi') emi = calcEmi(balance, rate, months);
      else months = monthsFor(balance, emi, rate);
    } else emi = 0;
  } else if (d.type === 'emi') {
    emi = r2(emi + value);
    months = monthsFor(balance, emi, rate);
  } else if (d.type === 'rate') {
    if (value > 100) throw problem('Please enter a valid interest rate.');
    rate = value;
    if (d.mode === 'tenure') months = monthsFor(balance, emi, rate);
    else emi = calcEmi(balance, rate, months);
  } else throw problem('Unknown change.');

  const rows = balance > 0 ? schedule({ balance, rate, emi, months, start: loan.start, from }) : [];
  const interest = (list) => list.reduce((s, e) => s + e.interest, 0);
  return {
    rows,
    result: {
      from, due: first.due, balance,
      emiBefore: first.emi, emiAfter: emi,
      rateBefore: first.rate, rateAfter: rate,
      leftBefore: old.length, leftAfter: rows.length,
      endBefore: old[old.length - 1].due, endAfter: rows.length ? rows[rows.length - 1].due : first.due,
      interestSaved: r2(interest(old) - interest(rows)),
    },
  };
}

// One line for the loan's change history.
function changeNote(d, result) {
  const inr = (v) => `₹${Number(v).toLocaleString('en-IN')}`;
  const what = {
    part: `Part payment of ${inr(d.value)} (${d.mode === 'emi' ? 'lower EMI' : 'shorter tenure'})`,
    emi: `EMI raised by ${inr(d.value)} to ${inr(result.emiAfter)}`,
    rate: `Rate changed from ${result.rateBefore}% to ${result.rateAfter}% (${d.mode === 'tenure' ? 'new tenure' : 'new EMI'})`,
  }[d.type];
  return `${result.due}: ${what}`;
}

module.exports = {
  problem, todayIso, addMonths, calcEmi, schedule, firstSchedule, parseLoan, loanView, whatIf, changeNote,
  fromLoanRow, toLoanRow, fromEmiRow, toEmiRow, isPaid,
};
