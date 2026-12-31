// API used by the full dashboard (same routes and JSON shapes as the original Python app).
const express = require('express');
const db = require('./sheets');
const savings = require('./savings');
const goals = require('./goals');

const router = express.Router();
const MONTH_ABBR = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const CATS = ['Income', 'Expense', 'Investment', 'Loan'];
const PAID = new Set(['Fully Paid', 'Partially Paid', 'Paid']);
const DEFAULT_DURATION = 10;

const num = (v) => Number(v) || 0;
const r2 = (v) => Math.round(v * 100) / 100;
const quarter = (m) => `Q${Math.floor((m - 1) / 3) + 1}`;

function bad(msg) {
  const e = new Error(msg);
  e.status = 400;
  e.publicMessage = msg;
  return e;
}

const wrap = (fn) => (req, res) =>
  fn(req, res).catch((e) => {
    console.error(e);
    if (e.publicMessage) return res.status(e.status || 400).json({ error: e.publicMessage });
    const x = db.explainError(e);
    res.status(500).json({ error: `${x.problem} ${x.fix}`, problem: x.problem, fix: x.fix });
  });

function parseDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) throw bad('Please pick a valid date.');
  const [y, m] = s.split('-').map(Number);
  return { Date: s, Month: m, Year: y, Quarter: quarter(m) };
}

function amount(v) {
  const n = Number(v);
  if (!isFinite(n)) throw bad('Please enter a valid amount.');
  return n;
}

async function ttInfo(name) {
  const { types } = await db.readAttributes();
  return types.find((t) => t.name === name) || { dr_cr: '', category: '' };
}

function filterRows(rows, f) {
  const eq = (a, b) => String(a ?? '') === String(b);
  return rows.filter(
    (r) =>
      (!f.year || eq(r.Year, f.year)) &&
      (!f.month || eq(r.Month, f.month)) &&
      (!f.quarter || r.Quarter === f.quarter) &&
      (!f.category || r.Category === f.category) &&
      (!f.transaction_type || r['Transaction Type'] === f.transaction_type) &&
      (!f.bank || r.Bank === f.bank)
  );
}

const linkedId = (r) => {
  const v = r['Linked Actual ID'];
  return v === null || v === undefined || v === '' || isNaN(Number(v)) ? null : Number(v);
};

// ── Setup check: can we read the sheet? ──────────────────────────────────────
router.get('/status', async (req, res) => {
  try {
    await db.ensureSetup();
    const a = await db.readAttributes();
    const warn = [];
    if (!a.types.length) warn.push('The Attributes tab has no transaction types.');
    if (!a.banks.length) warn.push('The Attributes tab has no banks.');
    res.json({ ok: true, warnings: warn });
  } catch (e) {
    console.error(e);
    res.json({ ok: false, ...db.explainError(e) });
  }
});

// ── Attributes ────────────────────────────────────────────────────────────────
router.get(
  '/attributes',
  wrap(async (req, res) => {
    const a = await db.readAttributes();
    const now = new Date().getFullYear();
    const years = [];
    for (let y = 2020; y <= now + 5; y++) years.push(y);
    res.json({
      transaction_types: a.types,
      banks: a.banks,
      statuses: a.statuses,
      invest_types: a.investTypes,
      years,
    });
  })
);

// ── Actuals ───────────────────────────────────────────────────────────────────
router.get(
  '/actuals',
  wrap(async (req, res) => res.json(filterRows(await db.readTab('Actuals'), req.query)))
);

router.post(
  '/actuals',
  wrap(async (req, res) => {
    const d = req.body || {};
    if (!d.transaction_type) throw bad('Please pick a transaction type.');
    const tt = await ttInfo(d.transaction_type);
    const row = await db.appendRow('Actuals', {
      ...parseDate(d.date),
      'Transaction Type': d.transaction_type,
      Category: tt.category,
      'DR/CR': tt.dr_cr,
      Description: d.description || '',
      Amount: amount(d.amount),
      Bank: d.bank || '',
      Status: d.status || 'Yet to be Paid',
      Notes: d.notes || '',
    });
    res.json({ id: row.ID, status: 'ok' });
  })
);

router.put(
  '/actuals/:id',
  wrap(async (req, res) => {
    const id = Number(req.params.id);
    const d = req.body || {};
    const upd = {};
    let dt = null;
    if ('date' in d) Object.assign(upd, (dt = parseDate(d.date)));
    if ('transaction_type' in d) {
      const tt = await ttInfo(d.transaction_type);
      Object.assign(upd, { 'Transaction Type': d.transaction_type, Category: tt.category, 'DR/CR': tt.dr_cr });
    }
    for (const [f, k] of [['description', 'Description'], ['amount', 'Amount'], ['bank', 'Bank'], ['status', 'Status'], ['notes', 'Notes']])
      if (f in d) upd[k] = f === 'amount' ? amount(d[f]) : d[f];
    await db.updateById('Actuals', id, upd);

    // Keep a linked Investment Tracker entry in step.
    let trackerUpdated = false;
    const tr = (await db.readTab('InvestTracker')).find((r) => linkedId(r) === id);
    if (tr) {
      const tu = {};
      if (dt) Object.assign(tu, dt);
      if ('amount' in d) tu.Amount = amount(d.amount);
      if ('bank' in d) tu.Bank = d.bank;
      if (Object.keys(tu).length) {
        await db.updateById('InvestTracker', tr.ID, tu);
        trackerUpdated = true;
      }
    }
    res.json({ status: 'ok', tracker_updated: trackerUpdated });
  })
);

router.delete(
  '/actuals/:id',
  wrap(async (req, res) => {
    const id = Number(req.params.id);
    const tr = (await db.readTab('InvestTracker')).find((r) => linkedId(r) === id);
    await db.deleteById('Actuals', id);
    if (tr) await db.deleteById('InvestTracker', tr.ID);
    res.json({ status: 'ok', tracker_deleted: !!tr });
  })
);

router.post(
  '/actuals/bulk-delete',
  wrap(async (req, res) => {
    const ids = (req.body.ids || []).map(Number);
    let trackerDeleted = 0;
    if (ids.length) {
      const set = new Set(ids);
      const linked = (await db.readTab('InvestTracker')).filter((r) => set.has(linkedId(r))).map((r) => r.ID);
      await db.deleteByIds('Actuals', ids);
      if (linked.length) trackerDeleted = await db.deleteByIds('InvestTracker', linked);
    }
    res.json({ status: 'ok', deleted: ids.length, tracker_deleted: trackerDeleted });
  })
);

// ── Budget ────────────────────────────────────────────────────────────────────
router.get(
  '/budget',
  wrap(async (req, res) => res.json(filterRows(await db.readTab('Budget'), req.query)))
);

router.post(
  '/budget',
  wrap(async (req, res) => {
    const d = req.body || {};
    const mo = Number(d.month);
    const yr = Number(d.year);
    if (!mo || !yr) throw bad('Please pick a month and year.');
    if (!d.transaction_type) throw bad('Please pick a transaction type.');
    const tt = await ttInfo(d.transaction_type);
    const row = await db.appendRow('Budget', {
      Month: mo,
      Year: yr,
      Quarter: quarter(mo),
      'Transaction Type': d.transaction_type,
      Category: tt.category,
      'DR/CR': tt.dr_cr,
      Description: d.description || '',
      Amount: amount(d.amount),
      Bank: d.bank || '',
      Notes: d.notes || '',
    });
    res.json({ id: row.ID, status: 'ok' });
  })
);

router.put(
  '/budget/:id',
  wrap(async (req, res) => {
    const d = req.body || {};
    const upd = {};
    if ('month' in d && 'year' in d) {
      const mo = Number(d.month);
      Object.assign(upd, { Month: mo, Year: Number(d.year), Quarter: quarter(mo) });
    }
    if ('transaction_type' in d) {
      const tt = await ttInfo(d.transaction_type);
      Object.assign(upd, { 'Transaction Type': d.transaction_type, Category: tt.category, 'DR/CR': tt.dr_cr });
    }
    for (const [f, k] of [['description', 'Description'], ['amount', 'Amount'], ['bank', 'Bank'], ['notes', 'Notes']])
      if (f in d) upd[k] = f === 'amount' ? amount(d[f]) : d[f];
    await db.updateById('Budget', Number(req.params.id), upd);
    res.json({ status: 'ok' });
  })
);

router.delete(
  '/budget/:id',
  wrap(async (req, res) => {
    await db.deleteById('Budget', Number(req.params.id));
    res.json({ status: 'ok' });
  })
);

router.post(
  '/budget/bulk-delete',
  wrap(async (req, res) => {
    const ids = (req.body.ids || []).map(Number);
    if (ids.length) await db.deleteByIds('Budget', ids);
    res.json({ status: 'ok', deleted: ids.length });
  })
);

// Copy one year's budget into another (multi-year support). Only if the target year is empty.
router.post(
  '/budget/copy',
  wrap(async (req, res) => {
    const from = Number(req.body.from);
    const to = Number(req.body.to);
    if (!from || !to || from === to) throw bad('Pick two different years.');
    const budget = await db.readTab('Budget');
    if (budget.some((r) => Number(r.Year) === to)) throw bad(`${to} already has a budget.`);
    const rows = budget.filter((r) => Number(r.Year) === from).map((r) => ({ ...r, ID: undefined, Year: to }));
    if (!rows.length) throw bad(`${from} has no budget to copy.`);
    const ids = await db.appendRows('Budget', rows);
    res.json({ status: 'ok', copied: ids.length });
  })
);

// ── Planning (recurring entries) ──────────────────────────────────────────────
router.post(
  '/planning',
  wrap(async (req, res) => {
    const d = req.body || {};
    let [m, y] = [Number(d.start_month), Number(d.start_year)];
    const [em, ey] = [Number(d.end_month), Number(d.end_year)];
    if (!m || !y || !em || !ey) throw bad('Please pick start and end month/year.');
    if (!d.transaction_type) throw bad('Please pick a transaction type.');
    const target = d.target || 'budget';
    const amt = amount(d.amount);
    const tt = await ttInfo(d.transaction_type);
    const pairs = [];
    while (y < ey || (y === ey && m <= em)) {
      pairs.push([m, y]);
      if (++m > 12) (m = 1), y++;
      if (pairs.length > 600) throw bad('That range is too long.');
    }
    const common = {
      'Transaction Type': d.transaction_type,
      Category: tt.category,
      'DR/CR': tt.dr_cr,
      Description: d.description || '',
      Amount: amt,
      Bank: d.bank || '',
      Notes: d.notes || '',
    };
    const created = { actuals: 0, budget: 0 };
    if (target === 'budget' || target === 'both')
      created.budget = (
        await db.appendRows('Budget', pairs.map(([mo, yr]) => ({ ...common, Month: mo, Year: yr, Quarter: quarter(mo) })))
      ).length;
    if (target === 'actuals' || target === 'both')
      created.actuals = (
        await db.appendRows(
          'Actuals',
          pairs.map(([mo, yr]) => ({
            ...common,
            Date: `${yr}-${String(mo).padStart(2, '0')}-01`,
            Month: mo,
            Year: yr,
            Quarter: quarter(mo),
            Status: d.status || 'Yet to be Paid',
          }))
        )
      ).length;
    res.json({ status: 'ok', created, months: pairs.length });
  })
);

// ── Dashboard ─────────────────────────────────────────────────────────────────
router.get(
  '/dashboard',
  wrap(async (req, res) => {
    const mode = req.query.mode || 'mom';
    const fy = req.query.year;
    const fc = req.query.category;
    const [actuals, budget] = await Promise.all([db.readTab('Actuals'), db.readTab('Budget')]);

    const periodKey = (r) => {
      const m = num(r.Month);
      const y = num(r.Year);
      const qq = r.Quarter || '';
      if (mode === 'yoy') return y ? String(y) : '';
      if (mode === 'qoq') return qq && y ? `${qq}-${String(y).slice(2)}` : '';
      return m && y ? `${MONTH_ABBR[m]}-${String(y).slice(2)}` : '';
    };
    const sortKey = (p) => {
      if (mode === 'yoy') return [Number(p) || 9999, 0];
      const [a, b] = p.split('-');
      if (mode === 'qoq') return [Number(b), Number(String(a).slice(1))];
      return [Number(b), MONTH_ABBR.indexOf(a)];
    };
    const filt = (rows) => rows.filter((x) => (!fy || String(x.Year) === fy) && (!fc || x.Category === fc));
    const aggregate = (rows) => {
      const b = {};
      for (const r of rows) {
        const pk = periodKey(r);
        if (!pk) continue;
        let cat = r.Category || 'Other';
        if (!CATS.includes(cat)) cat = 'Other';
        b[pk] ||= Object.fromEntries(CATS.map((c) => [c, 0]));
        b[pk][cat] = (b[pk][cat] || 0) + num(r.Amount);
      }
      return b;
    };
    const act = aggregate(filt(actuals));
    const bud = aggregate(filt(budget));
    const periods = [...new Set([...Object.keys(act), ...Object.keys(bud)])].sort((a, b) => {
      const [x, y] = [sortKey(a), sortKey(b)];
      return x[0] - y[0] || x[1] - y[1];
    });
    const sumRows = filt(actuals);
    const budRows = filt(budget);
    const tot = (rows, c) => rows.filter((r) => r.Category === c).reduce((s, r) => s + num(r.Amount), 0);
    const breakdown = {};
    for (const r of sumRows) {
      if (savings.isSavingsLoan(r)) continue; // not income or expense
      const k = r['Transaction Type'] || 'Other';
      breakdown[k] = (breakdown[k] || 0) + num(r.Amount);
    }
    const inc = tot(sumRows, 'Income');
    const exp = tot(sumRows, 'Expense');
    const loan = tot(sumRows, 'Loan');
    // Borrowing from savings adds to disposable income for that period; repaying reduces it.
    const savBy = (rows) => {
      const out = {};
      for (const r of rows) {
        const pk = periodKey(r);
        if (pk) out[pk] = (out[pk] || 0) + savings.cashEffect(r);
      }
      return out;
    };
    const savAct = savBy(sumRows);
    const savBud = savBy(budRows);
    const sav = savings.totals(sumRows);
    const savB = savings.totals(budRows);
    res.json({
      periods,
      actuals: Object.fromEntries(CATS.map((c) => [c, periods.map((p) => act[p]?.[c] || 0)])),
      budget: Object.fromEntries(CATS.map((c) => [c, periods.map((p) => bud[p]?.[c] || 0)])),
      savings_loan: {
        actual: periods.map((p) => savAct[p] || 0),
        budget: periods.map((p) => savBud[p] || 0),
      },
      summary: {
        total_income: inc,
        total_expense: exp,
        total_investment: tot(sumRows, 'Investment'),
        total_loan: loan,
        savings_borrowed: sav.borrowed,
        savings_repaid: sav.repaid,
        budget_savings_net: savB.net,
        net_savings: inc - exp - loan + sav.net,
        budget_income: tot(budRows, 'Income'),
        budget_expense: tot(budRows, 'Expense'),
        budget_investment: tot(budRows, 'Investment'),
      },
      breakdown,
    });
  })
);

// ── Investment forecast inputs ────────────────────────────────────────────────
router.get(
  '/investments',
  wrap(async (req, res) => {
    const rows = (await db.readTab('Investments'))
      .filter((r) => r['Investment Type'])
      .map((r) => ({
        label: String(r['Investment Type']),
        id: String(r['Type ID'] || ''),
        opening: num(r['Opening Balance']),
        monthly: num(r['Monthly Contribution']),
        rate: num(r['Annual Return %']),
        target: num(r['Target Amount']),
        duration: Math.trunc(num(r['Duration (Years)'])) || DEFAULT_DURATION,
      }));
    res.json(rows);
  })
);

router.post(
  '/investments',
  wrap(async (req, res) => {
    const payload = Array.isArray(req.body) ? req.body : [];
    const rows = await db.readTab('Investments');
    for (const d of payload) {
      const row = rows.find((r) => String(r['Type ID'] || '') === String(d.id));
      if (!row) continue;
      // Investments has no ID column, so match on the row's position instead.
      await updateInvestmentRow(row['Type ID'], {
        'Opening Balance': num(d.opening),
        'Monthly Contribution': num(d.monthly),
        'Annual Return %': num(d.rate),
        'Target Amount': num(d.target),
        'Duration (Years)': Math.trunc(num(d.duration)) || DEFAULT_DURATION,
      });
    }
    res.json({ status: 'ok' });
  })
);

// The Investments tab is keyed by "Type ID" (column B) or by label (column A).
async function updateInvestmentRow(key, updates, byLabel) {
  return db.updateWhere('Investments', (r) => String(byLabel ? r['Investment Type'] : r['Type ID']) === String(key), updates);
}

// ── Investment tracker ────────────────────────────────────────────────────────
router.get(
  '/invest-tracker',
  wrap(async (req, res) => {
    const f = req.query;
    const rows = (await db.readTab('InvestTracker')).filter(
      (r) =>
        (!f.invest_type || r['Investment Type'] === f.invest_type) &&
        (!f.instrument || r['Instrument Name'] === f.instrument) &&
        (!f.txn_type || r['Transaction Type'] === f.txn_type) &&
        (!f.year || String(r.Year) === f.year) &&
        (!f.month || String(r.Month) === f.month)
    );
    res.json(rows);
  })
);

router.post(
  '/invest-tracker',
  wrap(async (req, res) => {
    const d = req.body || {};
    const dt = parseDate(d.date);
    const units = num(d.units);
    const unitCost = num(d.unit_cost);
    const amt = d.amount === undefined || d.amount === '' || d.amount === null ? units * unitCost : num(d.amount);
    const bank = d.bank || '';
    const txn = d.txn_type || 'Buy';
    let linked = null;
    if (d.sync_to_actuals && txn !== 'Opening Balance' && d.actual_transaction_type && bank && amt > 0) {
      const tt = await ttInfo(d.actual_transaction_type);
      const a = await db.appendRow('Actuals', {
        ...dt,
        'Transaction Type': d.actual_transaction_type,
        Category: tt.category,
        'DR/CR': tt.dr_cr,
        Description: d.instrument_name ? `${d.invest_type || ''}: ${d.instrument_name}` : d.invest_type || '',
        Amount: amt,
        Bank: bank,
        Status: 'Fully Paid',
        Notes: 'Auto-synced from Investment Tracker',
      });
      linked = a.ID;
    }
    const row = await db.appendRow('InvestTracker', {
      ...dt,
      'Investment Type': d.invest_type || '',
      'Instrument Name': d.instrument_name || '',
      'Transaction Type': txn,
      Units: units,
      'Unit Cost': unitCost,
      Amount: amt,
      Notes: d.notes || '',
      Bank: bank,
      'Linked Actual ID': linked,
    });
    res.json({ id: row.ID, status: 'ok', linked_actual_id: linked });
  })
);

router.put(
  '/invest-tracker/:id',
  wrap(async (req, res) => {
    const id = Number(req.params.id);
    const d = req.body || {};
    const tr = (await db.readTab('InvestTracker')).find((r) => Number(r.ID) === id);
    const linked = tr ? linkedId(tr) : null;
    const upd = {};
    let dt = null;
    if ('date' in d) Object.assign(upd, (dt = parseDate(d.date)));
    for (const [f, k] of [['invest_type', 'Investment Type'], ['instrument_name', 'Instrument Name'], ['txn_type', 'Transaction Type'], ['notes', 'Notes'], ['bank', 'Bank']])
      if (f in d) upd[k] = d[f];
    for (const [f, k] of [['units', 'Units'], ['unit_cost', 'Unit Cost'], ['amount', 'Amount']]) if (f in d) upd[k] = num(d[f]);
    await db.updateById('InvestTracker', id, upd);
    if (linked) {
      const au = {};
      if (dt) Object.assign(au, dt);
      if ('amount' in d) au.Amount = num(d.amount);
      if ('bank' in d) au.Bank = d.bank;
      const it = d.invest_type || tr?.['Investment Type'] || '';
      const inst = d.instrument_name || tr?.['Instrument Name'] || '';
      au.Description = `${it}: ${inst}`;
      await db.updateById('Actuals', linked, au);
    }
    res.json({ status: 'ok' });
  })
);

router.delete(
  '/invest-tracker/:id',
  wrap(async (req, res) => {
    const id = Number(req.params.id);
    const tr = (await db.readTab('InvestTracker')).find((r) => Number(r.ID) === id);
    await db.deleteById('InvestTracker', id);
    if (tr && linkedId(tr)) await db.deleteById('Actuals', linkedId(tr));
    res.json({ status: 'ok' });
  })
);

router.post(
  '/invest-tracker/bulk-delete',
  wrap(async (req, res) => {
    const ids = (req.body.ids || []).map(Number);
    if (ids.length) {
      const set = new Set(ids);
      const linked = (await db.readTab('InvestTracker'))
        .filter((r) => set.has(Number(r.ID)) && linkedId(r))
        .map(linkedId);
      await db.deleteByIds('InvestTracker', ids);
      if (linked.length) await db.deleteByIds('Actuals', linked);
    }
    res.json({ status: 'ok', deleted: ids.length });
  })
);

router.get(
  '/invest-tracker/portfolio',
  wrap(async (req, res) => {
    const rows = await db.readTab('InvestTracker');
    const byType = {};
    const byInst = {};
    for (const r of rows) {
      const it = r['Investment Type'] || 'Other';
      const inst = r['Instrument Name'] || 'Unknown';
      const tt = r['Transaction Type'] || 'Buy';
      const amt = num(r.Amount);
      const u = num(r.Units);
      const bt = (byType[it] ||= { invested: 0, withdrawn: 0, units: 0, instruments: new Set() });
      const bi = (byInst[inst] ||= { invest_type: it, invested: 0, withdrawn: 0, units: 0, total_cost: 0, avg_cost: 0 });
      if (tt === 'Buy' || tt === 'Opening Balance') {
        bt.invested += amt;
        bt.units += u;
        bi.invested += amt;
        bi.units += u;
        bi.total_cost += u * num(r['Unit Cost']);
      } else if (tt === 'Sell' || tt === 'Withdraw') {
        bt.withdrawn += amt;
        bt.units -= u;
        bi.withdrawn += amt;
        bi.units -= u;
      } else if (tt === 'Dividend') {
        bt.invested += amt;
        bi.invested += amt;
      }
      bt.instruments.add(inst);
      if (bi.units > 0) bi.avg_cost = Math.round((bi.total_cost / Math.max(bi.units, 0.0001)) * 10000) / 10000;
    }
    res.json({
      by_type: Object.entries(byType).map(([it, v]) => ({
        invest_type: it,
        invested: r2(v.invested),
        withdrawn: r2(v.withdrawn),
        net_value: r2(Math.max(v.invested - v.withdrawn, 0)),
        units: Math.round(Math.max(v.units, 0) * 10000) / 10000,
        instrument_count: v.instruments.size,
      })),
      by_instrument: Object.entries(byInst).map(([inst, v]) => ({
        instrument: inst,
        invest_type: v.invest_type,
        invested: r2(v.invested),
        withdrawn: r2(v.withdrawn),
        net_value: r2(Math.max(v.invested - v.withdrawn, 0)),
        units: Math.round(Math.max(v.units, 0) * 10000) / 10000,
        avg_cost: r2(v.avg_cost),
      })),
    });
  })
);

router.post(
  '/invest-tracker/sync-to-forecast',
  wrap(async (req, res) => {
    const net = {};
    for (const r of await db.readTab('InvestTracker')) {
      const it = r['Investment Type'] || '';
      const tt = r['Transaction Type'] || 'Buy';
      net[it] ||= 0;
      if (tt === 'Buy' || tt === 'Opening Balance') net[it] += num(r.Amount);
      else if (tt === 'Sell' || tt === 'Withdraw') net[it] -= num(r.Amount);
    }
    for (const [label, v] of Object.entries(net))
      if (label) await updateInvestmentRow(label, { 'Opening Balance': r2(Math.max(v, 0)) }, true);
    res.json({ status: 'ok', synced: Object.fromEntries(Object.entries(net).map(([k, v]) => [k, r2(v)])) });
  })
);

// ── Cash flow ─────────────────────────────────────────────────────────────────
router.get(
  '/cashflow',
  wrap(async (req, res) => {
    const f = req.query;
    const rows = (await db.readTab('CashFlow')).filter(
      (r) =>
        (!f.year || String(r.Year) === f.year) &&
        (!f.month || String(r.Month) === f.month) &&
        (!f.type || r.Type === f.type) &&
        (!f.account || r.Account === f.account || r['To Account'] === f.account)
    );
    res.json(rows);
  })
);

router.post(
  '/cashflow',
  wrap(async (req, res) => {
    const d = req.body || {};
    const type = d.type || 'Opening Balance';
    const row = await db.appendRow('CashFlow', {
      ...parseDate(d.date),
      Account: d.account || '',
      'To Account': type === 'Transfer' ? d.to_account || '' : '',
      Amount: amount(d.amount),
      Type: type,
      Notes: d.notes || '',
    });
    res.json({ id: row.ID, status: 'ok' });
  })
);

router.put(
  '/cashflow/:id',
  wrap(async (req, res) => {
    const d = req.body || {};
    const upd = {};
    if ('date' in d) Object.assign(upd, parseDate(d.date));
    for (const [f, k] of [['account', 'Account'], ['to_account', 'To Account'], ['type', 'Type'], ['notes', 'Notes']])
      if (f in d) upd[k] = d[f];
    if ('amount' in d) upd.Amount = amount(d.amount);
    await db.updateById('CashFlow', Number(req.params.id), upd);
    res.json({ status: 'ok' });
  })
);

router.delete(
  '/cashflow/:id',
  wrap(async (req, res) => {
    await db.deleteById('CashFlow', Number(req.params.id));
    res.json({ status: 'ok' });
  })
);

router.post(
  '/cashflow/bulk-delete',
  wrap(async (req, res) => {
    const ids = (req.body.ids || []).map(Number);
    if (ids.length) await db.deleteByIds('CashFlow', ids);
    res.json({ status: 'ok', deleted: ids.length });
  })
);

router.get(
  '/cashflow/summary',
  wrap(async (req, res) => {
    const { year: yr, month: mo } = req.query;
    const { banks } = await db.readAttributes();
    const inPeriod = (r) => (!yr || String(r.Year) === yr) && (!mo || String(r.Month) === mo);
    const cf = (await db.readTab('CashFlow')).filter(inPeriod);
    const act = (await db.readTab('Actuals')).filter(inPeriod);
    const sum = (rows, pred) => rows.filter(pred).reduce((s, r) => s + num(r.Amount), 0);
    let totalCurrent = 0;
    let totalProjected = 0;
    const result = banks.map((bank) => {
      const opening = sum(cf, (r) => r.Account === bank && r.Type === 'Opening Balance');
      const tIn = sum(cf, (r) => r['To Account'] === bank && r.Type === 'Transfer');
      const tOut = sum(cf, (r) => r.Account === bank && r.Type === 'Transfer');
      const adjIn = sum(cf, (r) => r.Account === bank && r.Type === 'Adjustment In');
      const adjOut = sum(cf, (r) => r.Account === bank && r.Type === 'Adjustment Out');
      const crPaid = sum(act, (r) => r.Bank === bank && r['DR/CR'] === 'CR' && PAID.has(r.Status));
      const drPaid = sum(act, (r) => r.Bank === bank && r['DR/CR'] === 'DR' && PAID.has(r.Status));
      const projOut = sum(act, (r) => r.Bank === bank && r['DR/CR'] === 'DR' && r.Status === 'Yet to be Paid');
      const projIn = sum(act, (r) => r.Bank === bank && r['DR/CR'] === 'CR' && r.Status === 'Yet to be Paid');
      const current = opening + tIn - tOut + adjIn - adjOut + crPaid - drPaid;
      const projected = current + projIn - projOut;
      totalCurrent += current;
      totalProjected += projected;
      return {
        bank,
        opening_balance: r2(opening),
        transfers_in: r2(tIn),
        transfers_out: r2(tOut),
        adjustments_in: r2(adjIn),
        adjustments_out: r2(adjOut),
        actuals_cr_paid: r2(crPaid),
        actuals_dr_paid: r2(drPaid),
        current_balance: r2(current),
        projected_out: r2(projOut),
        projected_in: r2(projIn),
        projected_balance: r2(projected),
      };
    });
    res.json({
      banks: result,
      total_current: r2(totalCurrent),
      total_projected: r2(totalProjected),
      projected_actuals: act.filter((r) => r.Status === 'Yet to be Paid'),
    });
  })
);

// ── Savings loan (savings treated as a loan to yourself) ─────────────────────
router.get(
  '/savings-loan',
  wrap(async (req, res) => {
    const year = Number(req.query.year) || new Date().getFullYear();
    res.json(savings.savingsView(await db.readTab('Actuals'), year));
  })
);

// ── My Year (theme, goals and quarterly check-ins) ───────────────────────────
// The leading ' keeps typed text as text, so a note like "- spend less" isn't read as a formula.
const asText = (v, max) => {
  const t = String(v ?? '').trim().slice(0, max);
  return t ? `'${t}` : '';
};
const planYear = (v) => {
  const y = Number(v);
  if (!Number.isInteger(y) || y < 2000 || y > 2100) throw bad('Please pick a year.');
  return y;
};

router.get(
  '/my-year',
  wrap(async (req, res) => {
    const [years, goalRows, actuals] = await Promise.all([db.readTab('MyYear'), db.readTab('Goals'), db.readTab('Actuals')]);
    res.json(goals.myYearView(years, goalRows, actuals, req.query.year));
  })
);

function goalRow(d) {
  if (!Object.hasOwn(goals.TYPES, d.type)) throw bad('Please pick what kind of goal this is.');
  if (!String(d.name || '').trim()) throw bad('Please give the goal a name.');
  const target = amount(d.target);
  if (target <= 0) throw bad('Please enter a target amount.');
  const due = Number(d.due);
  if (!Number.isInteger(due) || due < 1 || due > 12) throw bad('Please pick a month.');
  return {
    Goal: asText(d.name, 80),
    Type: d.type,
    'Counts Entries Of': goals.TYPES[d.type].category ? asText(d.track, 100) : '',
    'Target Amount': target,
    'Target Month': due,
    'Saved So Far': d.type === 'custom' ? amount(d.saved || 0) : '',
  };
}

router.post(
  '/my-year/goals',
  wrap(async (req, res) => {
    const d = req.body || {};
    const row = goalRow(d);
    const year = planYear(d.year);
    if ((await db.readTab('Goals')).filter((g) => num(g.Year) === year).length >= goals.MAX_GOALS)
      throw bad(`You can have up to ${goals.MAX_GOALS} goals a year.`);
    const added = await db.appendRow('Goals', { Year: year, ...row });
    res.json({ id: added.ID, status: 'ok' });
  })
);

router.put(
  '/my-year/goals/:id',
  wrap(async (req, res) => {
    if (!(await db.updateById('Goals', req.params.id, goalRow(req.body || {})))) throw bad('That goal no longer exists.');
    res.json({ status: 'ok' });
  })
);

router.delete(
  '/my-year/goals/:id',
  wrap(async (req, res) => {
    await db.deleteById('Goals', req.params.id);
    res.json({ status: 'ok' });
  })
);

// Saves the theme and/or check-ins that were sent. One row per year.
router.put(
  '/my-year/:year',
  wrap(async (req, res) => {
    const year = planYear(req.params.year);
    const d = req.body || {};
    const upd = {};
    if ('theme' in d) upd.Theme = asText(d.theme, 80);
    if ('why' in d) upd.Why = asText(d.why, 300);
    for (const q of [1, 2, 3, 4]) if (`q${q}` in d) upd[`Q${q} Check-in`] = asText(d[`q${q}`], 2000);
    if (!(await db.updateWhere('MyYear', (r) => num(r.Year) === year, upd))) await db.appendRow('MyYear', { Year: year, ...upd });
    res.json({ status: 'ok' });
  })
);

// ── Reconciliation ────────────────────────────────────────────────────────────
router.get(
  '/reconciliation',
  wrap(async (req, res) => {
    const f = req.query;
    const allActuals = await db.readTab('Actuals');
    // Borrow/repay savings get their own rows; opening balances are not transactions, so they stay out.
    const moves = (r) => ['borrow', 'repay'].includes(savings.kindOf(r['Transaction Type']));
    const listed = (r) => !savings.isSavingsLoan(r) || moves(r);
    const actualsAll = filterRows(allActuals, f);
    const budgetAll = filterRows(await db.readTab('Budget'), f);
    const actuals = actualsAll.filter(listed);
    const budget = budgetAll.filter(listed);
    // Borrow/repay savings still change the money left over, so send their totals separately.
    const savA = savings.totals(actualsAll);
    const savB = savings.totals(budgetAll);
    const agg = (rows) => {
      const out = {};
      for (const r of rows) {
        const tt = r['Transaction Type'] || 'Other';
        const effect = moves(r) ? savings.cashEffect(r) : null; // 0 when cancelled, like the savings totals
        out[tt] ||= {
          amount: 0,
          count: 0,
          category: effect === null ? r.Category || '' : savings.CATEGORY,
          dr_cr: r['DR/CR'] || '',
        };
        out[tt].amount += effect === null ? num(r.Amount) : Math.abs(effect);
        out[tt].count += 1;
      }
      return out;
    };
    const a = agg(actuals);
    const b = agg(budget);
    const statusBy = {};
    for (const r of actuals) {
      const tt = r['Transaction Type'] || 'Other';
      const st = r.Status || 'Unknown';
      statusBy[tt] ||= {};
      statusBy[tt][st] = (statusBy[tt][st] || 0) + 1;
    }
    const empty = { amount: 0, count: 0, category: '', dr_cr: '' };
    const rows = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort().map((tt) => {
      const ai = a[tt] || empty;
      const bi = b[tt] || empty;
      const variance = ai.amount - bi.amount;
      return {
        transaction_type: tt,
        category: ai.category || bi.category,
        dr_cr: ai.dr_cr || bi.dr_cr,
        actual: r2(ai.amount),
        actual_count: ai.count,
        budget: r2(bi.amount),
        budget_count: bi.count,
        variance: r2(variance),
        variance_pct: bi.amount ? Math.round((variance / bi.amount) * 1000) / 10 : null,
        status_breakdown: statusBy[tt] || {},
      };
    });
    const catTotals = {};
    for (const r of rows) {
      if (r.category === savings.CATEGORY) continue; // not income or expense; sent as savings_loan below
      const c = r.category || 'Other';
      catTotals[c] ||= { actual: 0, budget: 0 };
      catTotals[c].actual += r.actual;
      catTotals[c].budget += r.budget;
    }
    for (const c in catTotals) catTotals[c].variance = r2(catTotals[c].actual - catTotals[c].budget);
    const byBank = {};
    for (const r of filterRows(allActuals, { year: f.year, month: f.month, quarter: f.quarter })) {
      const k = r.Bank || 'Unknown';
      byBank[k] = r2((byBank[k] || 0) + num(r.Amount));
    }
    res.json({
      rows,
      category_totals: catTotals,
      by_bank: byBank,
      savings_loan: {
        borrowed: { actual: r2(savA.borrowed), budget: r2(savB.borrowed) },
        repaid: { actual: r2(savA.repaid), budget: r2(savB.repaid) },
      },
    });
  })
);

router.get(
  '/reconciliation/detail',
  wrap(async (req, res) => {
    const f = { ...req.query, category: undefined, bank: undefined };
    res.json({
      actuals: filterRows(await db.readTab('Actuals'), f),
      budget: filterRows(await db.readTab('Budget'), f),
    });
  })
);

module.exports = router;
