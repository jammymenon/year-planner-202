const test = require('node:test');
const assert = require('node:assert');
const { goalView, myYearView, today } = require('../lib/goals');

const act = (Month, type, Category, Amount, Status = 'Fully Paid', extra = {}) => ({
  Year: 2027, Month, 'Transaction Type': type, Category, 'DR/CR': 'DR', Amount, Status, ...extra,
});
const goal = (o) => ({ ID: 1, Year: 2027, Goal: 'g', 'Target Amount': 1200, 'Target Month': 12, ...o });
const at = (month, year = 2027) => ({ year, month });

test('only paid entries count; unpaid ones are shown as planned', () => {
  const rows = [
    act(1, '7. Mutual Fund', 'Investment', 100),
    act(2, '7. Mutual Fund', 'Investment', 100, 'Yet to be Paid'),
    act(1, '7. Mutual Fund', 'Investment', 100, 'Cancelled'),
    act(1, '7. Mutual Fund', 'Investment', 100, 'Fully Paid', { Year: 2028 }),
  ];
  const g = goalView(goal({ Type: 'invest' }), rows, at(2));
  assert.equal(g.progress, 100);
  assert.equal(g.planned, 100);
  assert.equal(g.status, 'on_track');
  assert.equal(g.perMonth, 100);
  assert.equal(goalView(goal({ Type: 'invest' }), rows, at(3)).status, 'behind');
});

test('a goal can follow one transaction type', () => {
  const rows = [act(1, '3. Housing Loan', 'Loan', 50), act(1, '29. Other EMI', 'Loan', 70)];
  assert.equal(goalView(goal({ Type: 'debt' }), rows, at(1)).progress, 120);
  assert.equal(goalView(goal({ Type: 'debt', 'Counts Entries Of': '29. Other EMI' }), rows, at(1)).progress, 70);
});

test('savings goal counts repayments only', () => {
  const rows = [act(1, '39. Repay Savings', 'Savings Loan', 30), act(1, '38. Borrow from Savings', 'Savings Loan', 500)];
  assert.equal(goalView(goal({ Type: 'savings' }), rows, at(1)).progress, 30);
});

test('spending limit', () => {
  const g = (amt, month) => goalView(goal({ Type: 'limit' }), [act(1, '37. Eating Out', 'Expense', amt)], at(month)).status;
  assert.equal(g(100, 1), 'on_track');
  assert.equal(g(101, 1), 'behind');
  assert.equal(g(1300, 6), 'over');
  assert.equal(goalView(goal({ Type: 'limit' }), [], at(1, 2028)).status, 'done');
});

test('before, at and after the target month', () => {
  const g = (saved, now) => goalView(goal({ Type: 'custom', 'Target Month': 6, 'Saved So Far': saved }), [], now);
  assert.equal(g(0, at(12, 2026)).status, 'upcoming');
  assert.equal(g(0, at(12, 2026)).perMonth, 200);
  assert.equal(g(1000, at(6)).perMonth, 200);
  assert.equal(g(1000, at(7)).status, 'missed');
  assert.equal(g(1200, at(7)).status, 'done');
});

test('each year is separate, and December opens next year', () => {
  const years = [{ Year: 2027, Theme: 'A' }];
  assert.equal(myYearView([], [], [], null, at(12, 2026)).year, 2027);
  assert.equal(myYearView([], [], [], null, at(5, 2026)).year, 2026);
  assert.equal(myYearView(years, [], [], null, at(12)).year, 2027);
  assert.equal(myYearView(years, [goal({ Type: 'custom' })], [], 2028, at(1, 2028)).goals.length, 0);
});

test('uses the date in India', () => {
  assert.deepEqual(today(new Date('2026-12-31T19:00:00Z')), { year: 2027, month: 1 });
});
