const test = require('node:test');
const assert = require('node:assert');
const L = require('../lib/loans');

const input = { lender: 'Bank', type: 'Home Loan', principal: 100000, rate: 12, tenure: 12, start: '2027-01-31' };
const make = (o = {}) => {
  const loan = L.parseLoan({ ...input, ...o });
  return { loan, emis: L.firstSchedule(loan) };
};
const sum = (rows, k) => Math.round(rows.reduce((s, e) => s + e[k], 0) * 100) / 100;

test('EMI and schedule', () => {
  const { loan, emis } = make();
  assert.equal(loan.emi, 8884.88);
  assert.equal(emis.length, 12);
  assert.equal(emis[0].interest, 1000);
  assert.equal(emis[11].closing, 0);
  assert.equal(sum(emis, 'principal'), 100000);
  assert.equal(L.calcEmi(1200, 0, 12), 100);
});

test('due dates stay on the start day, or the month end', () => {
  const { emis } = make();
  assert.deepEqual(emis.slice(0, 3).map((e) => e.due), ['2027-02-28', '2027-03-31', '2027-04-30']);
  assert.equal(emis[11].due, '2028-01-31');
});

test('where a loan stands', () => {
  const { loan, emis } = make();
  let v = L.loanView(loan, emis, '2027-04-01');
  assert.deepEqual([v.outstanding, v.left, v.overdue, v.termsLocked], [100000, 12, 2, false]);
  emis[0].status = 'Paid';
  v = L.loanView(loan, emis, '2027-03-31'); // due today is not overdue
  assert.deepEqual([v.outstanding, v.left, v.overdue, v.nextDue, v.termsLocked], [emis[1].opening, 11, 0, '2027-03-31', true]);
  emis.forEach((e) => (e.status = 'Paid'));
  v = L.loanView(loan, emis);
  assert.deepEqual([v.outstanding, v.emi, v.left, v.percent], [0, 0, 0, 100]);
});

test('part payment: finish sooner or lower the EMI', () => {
  const { loan, emis } = make();
  const a = L.whatIf(loan, emis, { type: 'part', value: 30000, mode: 'tenure', from: 3 });
  assert.equal(a.result.emiAfter, loan.emi);
  assert.ok(a.rows.length < 10 && a.result.interestSaved > 0);
  assert.deepEqual([a.rows[0].no, a.rows[0].due], [3, emis[2].due]);
  assert.equal(sum(a.rows, 'principal'), Math.round((emis[2].opening - 30000) * 100) / 100);
  const b = L.whatIf(loan, emis, { type: 'part', value: 30000, mode: 'emi', from: 3 });
  assert.equal(b.rows.length, 10);
  assert.ok(b.result.emiAfter < loan.emi && b.result.interestSaved < a.result.interestSaved);
});

test('part payment of the whole balance closes the loan; more is refused', () => {
  const { loan, emis } = make();
  const r = L.whatIf(loan, emis, { type: 'part', value: 100000, mode: 'tenure', from: 1 });
  assert.equal(r.rows.length, 0);
  assert.equal(L.loanView({ ...loan, changes: 'x' }, []).left, 0);
  assert.throws(() => L.whatIf(loan, emis, { type: 'part', value: 100001, from: 1 }), /more than/);
});

test('higher EMI and new rate', () => {
  const { loan, emis } = make();
  assert.ok(L.whatIf(loan, emis, { type: 'emi', value: 2000, from: 1 }).rows.length < 12);
  const up = L.whatIf(loan, emis, { type: 'rate', value: 15, mode: 'emi', from: 1 });
  assert.equal(up.rows.length, 12);
  assert.ok(up.result.emiAfter > loan.emi && up.result.interestSaved < 0);
  assert.equal(up.rows[0].rate, 15);
  assert.ok(L.whatIf(loan, emis, { type: 'rate', value: 30, mode: 'tenure', from: 1 }).rows.length > 12);
});

test('refuses changes that never repay or would drop a paid EMI', () => {
  const big = make({ principal: 1000000, tenure: 240 });
  assert.throws(() => L.whatIf(big.loan, big.emis, { type: 'rate', value: 20, mode: 'tenure', from: 1 }), /never end/);
  const { loan, emis } = make();
  emis[4].status = 'Paid';
  assert.throws(() => L.whatIf(loan, emis, { type: 'emi', value: 100, from: 2 }), /already marked paid/);
  assert.throws(() => L.parseLoan({ ...input, emi: 900 }), /does not cover/);
  assert.throws(() => L.parseLoan({ ...input, rate: '' }), /interest rate/);
});
