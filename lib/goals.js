// "My Year": the theme, goals and check-ins for a year. Pure functions, no Google calls.
const savings = require('./savings');
const num = (v) => Number(v) || 0;
const r2 = (v) => Math.round(v * 100) / 100;

const MAX_GOALS = 5;
// Goal types. "category" says which Actuals count; "custom" goals are updated by hand.
const TYPES = {
  invest: { category: 'Investment' },
  debt: { category: 'Loan' },
  savings: {},
  limit: { category: 'Expense' },
  custom: {},
};
// Same rule as the Cash Flow page. Many entries are logged ahead as "Yet to be Paid",
// so only paid ones count as progress.
const PAID = new Set(['Fully Paid', 'Partially Paid', 'Paid']);

// Today's year and month in India (the server's own clock is UTC).
function today(date = new Date()) {
  const [year, month] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit' })
    .format(date)
    .split('-')
    .map(Number);
  return { year, month };
}

function counts(goal, r) {
  if (goal.type === 'savings') return savings.kindOf(r['Transaction Type']) === 'repay';
  if (savings.isSavingsLoan(r) || r.Category !== TYPES[goal.type].category) return false;
  return !goal.track || r['Transaction Type'] === goal.track;
}

function goalView(row, actuals, now) {
  const goal = {
    id: row.ID,
    year: num(row.Year),
    name: String(row.Goal ?? ''),
    type: TYPES[row.Type] ? row.Type : 'custom',
    track: String(row['Counts Entries Of'] ?? ''),
    target: num(row['Target Amount']),
    due: Math.min(12, Math.max(1, num(row['Target Month']) || 12)),
    saved: num(row['Saved So Far']),
  };
  let progress = goal.saved;
  let planned = 0; // logged but not paid yet
  if (goal.type !== 'custom') {
    progress = 0;
    for (const r of actuals) {
      if (num(r.Year) !== goal.year || num(r.Month) > goal.due || !counts(goal, r)) continue;
      const status = String(r.Status || '').trim();
      // Refunds and withdrawals inside a category (CR) take away from it.
      const amt = r['DR/CR'] === 'CR' ? -num(r.Amount) : num(r.Amount);
      if (PAID.has(status)) progress += amt;
      else if (status !== 'Cancelled') planned += amt;
    }
  }

  const limit = goal.type === 'limit';
  const started = goal.year <= now.year;
  const ended = goal.year < now.year || (goal.year === now.year && now.month > goal.due);
  const left = goal.target - progress;
  let status;
  if (limit && left < 0) status = 'over';
  else if (!limit && left <= 0) status = 'done';
  else if (!started) status = 'upcoming';
  else if (ended) status = limit ? 'done' : 'missed';
  // Spending may use up this month's share; other goals are only judged on months that are over.
  else if (limit) status = progress <= (goal.target * now.month) / goal.due ? 'on_track' : 'behind';
  else status = progress >= (goal.target * (now.month - 1)) / goal.due ? 'on_track' : 'behind';

  const monthsLeft = ended ? 0 : started ? goal.due - now.month + 1 : goal.due;
  return {
    ...goal,
    progress: r2(progress),
    planned: r2(planned),
    percent: goal.target ? Math.max(0, Math.round((progress / goal.target) * 100)) : 0,
    status,
    monthsLeft,
    perMonth: monthsLeft && left > 0 ? Math.ceil(left / monthsLeft) : 0,
  };
}

// Year to open first: this year, unless it is empty and next year is planned or about to start.
function defaultYear(yearRows, goalRows, now) {
  const has = (y) =>
    goalRows.some((g) => num(g.Year) === y) || yearRows.some((r) => num(r.Year) === y && (r.Theme || r.Why));
  return !has(now.year) && (has(now.year + 1) || now.month === 12) ? now.year + 1 : now.year;
}

function myYearView(yearRows, goalRows, actuals, year, now = today()) {
  year = num(year) || defaultYear(yearRows, goalRows, now);
  const row = yearRows.find((r) => num(r.Year) === year) || {};
  const text = (k) => String(row[k] ?? '');
  const goals = goalRows.filter((g) => num(g.Year) === year).map((g) => goalView(g, actuals, now));
  return {
    year,
    theme: text('Theme'),
    why: text('Why'),
    checkins: [1, 2, 3, 4].map((q) => text(`Q${q} Check-in`)),
    currentQuarter: year === now.year ? Math.ceil(now.month / 3) : null,
    goals,
    maxGoals: MAX_GOALS,
    started: year <= now.year,
    onTrack: goals.filter((g) => g.status === 'done' || g.status === 'on_track').length,
  };
}

module.exports = { TYPES, MAX_GOALS, today, goalView, defaultYear, myYearView };
