// API for the "Ongoing Loans" page. Tabs: Loans (one row per loan) and LoanSchedule (one row per EMI).
const express = require('express');
const db = require('./sheets');
const loans = require('./loans');

const router = express.Router();

// One request at a time, so two quick taps can't write over each other.
let queue = Promise.resolve();
const wrap = (fn) => (req, res) => {
  const run = queue.then(() => fn(req, res));
  queue = run.catch((e) => {
    if (e.publicMessage) return res.status(e.status || 400).json({ error: e.publicMessage });
    console.error(e);
    const x = db.explainError(e);
    res.status(500).json({ error: `${x.problem} ${x.fix}` });
  });
};

// All loans with their EMIs. A loan typed straight into the sheet gets its schedule built here.
async function load() {
  const [loanRows, emiRows] = await Promise.all([db.readTab('Loans'), db.readTab('LoanSchedule')]);
  const all = loanRows.filter((r) => r.ID).map((r) => ({ loan: loans.fromLoanRow(r), emis: [] }));
  const byId = new Map(all.map((x) => [String(x.loan.id), x]));
  emiRows.map(loans.fromEmiRow).forEach((e) => byId.get(String(e.loanId))?.emis.push(e));
  all.forEach((x) => x.emis.sort((a, b) => a.no - b.no));

  const add = [];
  for (const x of all) {
    if (x.emis.length || x.loan.changes) continue; // a settled loan can have no EMIs left
    try {
      x.emis = loans.firstSchedule(loans.parseLoan(x.loan));
      add.push(...x.emis.map((e) => loans.toEmiRow(x.loan.id, e)));
    } catch (e) {
      if (!e.publicMessage) throw e;
      x.loan.problem = e.publicMessage;
    }
  }
  if (!add.length) return all;
  await db.batch([{ tab: 'LoanSchedule', append: add }]);
  return load(); // read again so every EMI has its row ID
}

async function find(id) {
  const x = (await load()).find((l) => String(l.loan.id) === String(id));
  if (!x) throw loans.problem('That loan no longer exists.');
  return x;
}

const ids = (emis) => emis.map((e) => e.id);
const detail = ({ loan, emis }) => ({ loan: loans.loanView(loan, emis), emis });

router.get(
  '/',
  wrap(async (req, res) => res.json({ today: loans.todayIso(), loans: (await load()).map((x) => loans.loanView(x.loan, x.emis)) }))
);

router.get('/:id', wrap(async (req, res) => res.json(detail(await find(req.params.id)))));

router.post(
  '/',
  wrap(async (req, res) => {
    const loan = loans.parseLoan(req.body || {});
    const id = await db.nextId('Loans');
    await db.batch([
      { tab: 'Loans', append: [loans.toLoanRow(loan)] },
      { tab: 'LoanSchedule', append: loans.firstSchedule(loan).map((e) => loans.toEmiRow(id, e)) },
    ]);
    res.json({ id, emi: loan.emi });
  })
);

router.put(
  '/:id',
  wrap(async (req, res) => {
    const x = await find(req.params.id);
    const d = req.body || {};
    const { termsLocked } = loans.loanView(x.loan, x.emis);
    const terms = ['principal', 'rate', 'tenure', 'emi', 'start'];
    // Once EMIs are paid or a change is applied, the terms stay and only the details can be edited.
    const next = termsLocked
      ? { ...x.loan, ...loans.parseLoan({ ...d, ...Object.fromEntries(terms.map((k) => [k, x.loan[k]])) }) }
      : loans.parseLoan(d);
    const ops = [{ tab: 'Loans', update: [{ id: x.loan.id, set: loans.toLoanRow(next) }] }];
    if (terms.some((k) => next[k] !== x.loan[k]))
      ops.push({
        tab: 'LoanSchedule',
        remove: ids(x.emis),
        append: loans.firstSchedule(next).map((e) => loans.toEmiRow(x.loan.id, e)),
      });
    await db.batch(ops);
    res.json({ status: 'ok' });
  })
);

router.delete(
  '/:id',
  wrap(async (req, res) => {
    const x = await find(req.params.id);
    await db.batch([
      { tab: 'Loans', remove: [x.loan.id] },
      { tab: 'LoanSchedule', remove: ids(x.emis) },
    ]);
    res.json({ status: 'ok' });
  })
);

// Marks one EMI paid or unpaid.
router.post(
  '/:id/emi/:no',
  wrap(async (req, res) => {
    const x = await find(req.params.id);
    const emi = x.emis.find((e) => e.no === Number(req.params.no));
    if (!emi) throw loans.problem('That EMI no longer exists.');
    const paid = !!(req.body || {}).paid;
    const set = { Status: paid ? 'Paid' : 'Pending', 'Paid On': paid ? loans.todayIso() : '' };
    await db.batch([{ tab: 'LoanSchedule', update: [{ id: emi.id, set }] }]);
    res.json(detail(await find(req.params.id)));
  })
);

// Marks every EMI that was due before today as paid on its due date.
router.post(
  '/:id/pay-past',
  wrap(async (req, res) => {
    const x = await find(req.params.id);
    const today = loans.todayIso();
    const update = x.emis
      .filter((e) => !loans.isPaid(e) && e.due < today)
      .map((e) => ({ id: e.id, set: { Status: 'Paid', 'Paid On': e.due } }));
    if (update.length) await db.batch([{ tab: 'LoanSchedule', update }]);
    res.json(detail(await find(req.params.id)));
  })
);

router.post(
  '/:id/whatif',
  wrap(async (req, res) => {
    const x = await find(req.params.id);
    res.json(loans.whatIf(x.loan, x.emis, req.body || {}).result);
  })
);

// Applies a what-if: EMIs from that date on are replaced by the new schedule.
router.post(
  '/:id/apply',
  wrap(async (req, res) => {
    const x = await find(req.params.id);
    const d = req.body || {};
    const { rows, result } = loans.whatIf(x.loan, x.emis, d);
    const note = loans.changeNote(d, result);
    await db.batch([
      { tab: 'Loans', update: [{ id: x.loan.id, set: { Changes: [x.loan.changes, note].filter(Boolean).join('\n') } }] },
      {
        tab: 'LoanSchedule',
        remove: ids(x.emis.filter((e) => e.no >= result.from)),
        append: rows.map((e, i) => loans.toEmiRow(x.loan.id, i ? e : { ...e, notes: note })),
      },
    ]);
    res.json(detail(await find(req.params.id)));
  })
);

module.exports = router;
