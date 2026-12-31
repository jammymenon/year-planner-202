const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const db = require('../lib/sheets');

const row = (type, Category, drcr, Amount, Status = 'Fully Paid') => ({
  Year: 2027, Month: 1, Quarter: 'Q1', 'Transaction Type': type, Category, 'DR/CR': drcr, Amount, Status, Bank: 'A',
});
const tabs = {
  Actuals: [
    row('1. Salary', 'Income', 'CR', 1000),
    row('38. Borrow from Savings', 'Savings Loan', 'CR', 300),
    row('38. Borrow from Savings', 'Savings Loan', 'CR', 50, 'Cancelled'),
    row('39. Repay Savings', 'Savings Loan', 'DR', 100),
    row('40. Savings Opening Balance', 'Savings Loan', '', 5000),
  ],
  Budget: [row('39. Repay Savings', 'Savings Loan', 'DR', 120)],
};

test('reconciliation lists borrow and repay, but not as income or expense', async (t) => {
  t.mock.method(db, 'readTab', async (name) => tabs[name]);
  const server = express().use(require('../lib/routes')).listen(0);
  t.after(() => server.close());
  const d = await (await fetch(`http://localhost:${server.address().port}/reconciliation?year=2027&month=1`)).json();
  const got = Object.fromEntries(d.rows.map((r) => [r.transaction_type, [r.category, r.actual, r.budget]]));
  assert.deepEqual(got, {
    '1. Salary': ['Income', 1000, 0],
    '38. Borrow from Savings': ['Savings Loan', 300, 0],
    '39. Repay Savings': ['Savings Loan', 100, 120],
  });
  assert.deepEqual(Object.keys(d.category_totals), ['Income']);
  assert.equal(d.savings_loan.borrowed.actual, 300);
});
