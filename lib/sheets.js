// All reading and writing of the Google Sheet lives here.
const { google } = require('googleapis');
const schema = require('./schema.json'); // column headers for each tab
const savings = require('./savings');

const TABS = ['Actuals', 'Budget', 'Attributes', 'Investments', 'InvestTracker', 'CashFlow', 'MyYear', 'Goals', 'Loans', 'LoanSchedule'];
const DATE_TABS = ['Actuals', 'InvestTracker', 'CashFlow'];
const DATE_COLUMNS = new Set(['Date', 'Start Date', 'Due Date', 'Paid On']);
const CACHE_MS = 15 * 1000;

let sheetsApi;
const sheetIds = {}; // tab name -> numeric sheetId
const cache = new Map(); // tab name -> { at, values }

// Reads a setting even if its name was typed slightly differently in Render
// (e.g. "sheet_id", "SHEET ID", "SHEET_ID " or "SHEETID").
function envLike(name) {
  if (process.env[name]) return process.env[name];
  const want = name.replace(/[^a-z0-9]/gi, '').toLowerCase();
  const key = Object.keys(process.env).find((k) => k.replace(/[^a-z0-9]/gi, '').toLowerCase() === want);
  return key ? process.env[key] : undefined;
}

// Accepts the bare ID, or a whole sheet link pasted by mistake, and strips quotes/spaces.
function spreadsheetId() {
  const raw = String(envLike('SHEET_ID') || '').trim().replace(/^["'<]+|["'>]+$/g, '');
  if (!raw) throw new Error('SHEET_ID is not set');
  const fromUrl = /\/d\/([a-zA-Z0-9_-]{20,})/.exec(raw);
  if (fromUrl) return fromUrl[1];
  const bare = /[a-zA-Z0-9_-]{25,}/.exec(raw);
  return bare ? bare[0] : raw;
}

function api() {
  if (sheetsApi) return sheetsApi;
  const raw = envLike('GOOGLE_SERVICE_ACCOUNT_JSON');
  if (!raw) throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is not set');
  const text = raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
  const auth = new google.auth.GoogleAuth({
    credentials: JSON.parse(text),
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });
  sheetsApi = google.sheets({ version: 'v4', auth });
  return sheetsApi;
}

const q = (tab) => `'${tab}'`;
const colLetter = (n) => {
  let s = '';
  for (n += 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

// Google Sheets date serial (days since 1899-12-30) <-> "YYYY-MM-DD"
function serialToIso(v) {
  if (typeof v !== 'number') return v;
  const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v * 86400000));
  return d.toISOString().slice(0, 10);
}
const isoToSerial = (iso) => Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86400000);

async function loadMeta() {
  const meta = await api().spreadsheets.get({ spreadsheetId: spreadsheetId() });
  for (const sh of meta.data.sheets) sheetIds[sh.properties.title] = sh.properties.sheetId;
}

// Creates any missing tab with its header row, and adds any missing columns.
async function ensureSetup() {
  const s = api();
  await loadMeta();
  const missing = TABS.filter((t) => !(t in sheetIds));
  if (missing.length) {
    const res = await s.spreadsheets.batchUpdate({
      spreadsheetId: spreadsheetId(),
      requestBody: { requests: missing.map((title) => ({ addSheet: { properties: { title } } })) },
    });
    for (const r of res.data.replies) sheetIds[r.addSheet.properties.title] = r.addSheet.properties.sheetId;
    await s.spreadsheets.values.batchUpdate({
      spreadsheetId: spreadsheetId(),
      requestBody: { valueInputOption: 'RAW', data: missing.map((t) => ({ range: `${q(t)}!A1`, values: [schema[t]] })) },
    });
    const fmt = [];
    for (const t of missing) {
      const id = sheetIds[t];
      fmt.push({
        updateSheetProperties: {
          properties: { sheetId: id, gridProperties: { frozenRowCount: 1 } },
          fields: 'gridProperties.frozenRowCount',
        },
      });
      if (DATE_TABS.includes(t))
        fmt.push({
          repeatCell: {
            range: { sheetId: id, startRowIndex: 1, startColumnIndex: 1, endColumnIndex: 2 },
            cell: { userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'yyyy-mm-dd' } } },
            fields: 'userEnteredFormat.numberFormat',
          },
        });
    }
    await s.spreadsheets.batchUpdate({ spreadsheetId: spreadsheetId(), requestBody: { requests: fmt } });
  }
  // Add columns that newer versions expect (e.g. Bank / Linked Actual ID on InvestTracker).
  for (const t of TABS) {
    if (t === 'Attributes' || missing.includes(t)) continue;
    const values = await readRaw(t, true);
    const header = (values[0] || []).map((h) => String(h).trim());
    const add = schema[t].filter((h) => !header.includes(h));
    if (add.length) {
      await s.spreadsheets.values.update({
        spreadsheetId: spreadsheetId(),
        range: `${q(t)}!${colLetter(header.length)}1`,
        valueInputOption: 'RAW',
        requestBody: { values: [add] },
      });
      cache.delete(t);
    }
  }
  await ensureSavingsTypes();
  return missing;
}

// Adds the "Savings Loan" transaction types to the Attributes tab if they are not there yet.
async function ensureSavingsTypes() {
  const v = await readRaw('Attributes', true);
  const names = v.slice(2).map((r) => String((r && r[0]) || '').trim()).filter(Boolean);
  const have = new Set(names.map(savings.kindOf).filter(Boolean));
  const add = savings.TYPES.filter((t) => !have.has(t.kind));
  if (!add.length) return;
  let last = 1; // index of the last row with a transaction type (row 2 is the sub-header)
  v.forEach((r, i) => {
    if (i >= 2 && r && String(r[0] || '').trim()) last = i;
  });
  let n = names.reduce((m, x) => Math.max(m, parseInt(x, 10) || 0), 0);
  await api().spreadsheets.values.update({
    spreadsheetId: spreadsheetId(),
    range: `${q('Attributes')}!A${last + 2}:C${last + 1 + add.length}`,
    valueInputOption: 'RAW',
    requestBody: { values: add.map((t) => [`${++n}. ${t.name}`, t.dr_cr, savings.CATEGORY]) },
  });
  cache.delete('Attributes');
}

async function readRaw(tab, fresh) {
  const hit = cache.get(tab);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.values;
  const res = await api().spreadsheets.values.get({
    spreadsheetId: spreadsheetId(),
    range: `${q(tab)}!A:Z`,
    valueRenderOption: 'UNFORMATTED_VALUE',
    dateTimeRenderOption: 'SERIAL_NUMBER',
  });
  const values = res.data.values || [];
  cache.set(tab, { at: Date.now(), values });
  return values;
}

function headerOf(values) {
  return (values[0] || []).map((h) => String(h).trim());
}

// Rows as objects keyed by header. Empty cells become null, dates become "YYYY-MM-DD".
async function readTab(tab) {
  const values = await readRaw(tab);
  const header = headerOf(values);
  return values
    .slice(1)
    .filter((r) => r.some((v) => v !== '' && v != null))
    .map((r) => {
      const o = {};
      header.forEach((h, i) => {
        if (!h) return;
        let v = r[i] === undefined || r[i] === '' ? null : r[i];
        if (DATE_COLUMNS.has(h)) v = serialToIso(v);
        if (typeof v === 'string') v = v.trim();
        o[h] = v;
      });
      return o;
    });
}

function toCells(header, row) {
  return header.map((h) => (row[h] === undefined || row[h] === null ? '' : row[h]));
}

async function nextId(tab) {
  const values = await readRaw(tab, true);
  return values.slice(1).reduce((m, r) => Math.max(m, Number(r[0]) || 0), 0) + 1;
}

// Appends rows (objects keyed by header). Gives each an ID. Returns the new IDs.
async function appendRows(tab, objs) {
  if (!objs.length) return [];
  const values = await readRaw(tab, true);
  const header = headerOf(values);
  let id = values.slice(1).reduce((m, r) => Math.max(m, Number(r[0]) || 0), 0);
  const ids = [];
  const rows = objs.map((o) => {
    ids.push(++id);
    return toCells(header, { ...o, ID: id });
  });
  await api().spreadsheets.values.append({
    spreadsheetId: spreadsheetId(),
    range: `${q(tab)}!A1`,
    valueInputOption: 'USER_ENTERED',
    insertDataOption: 'INSERT_ROWS',
    requestBody: { values: rows },
  });
  cache.delete(tab);
  return ids;
}

async function appendRow(tab, obj) {
  const [id] = await appendRows(tab, [obj]);
  return { ...obj, ID: id };
}

// Updates some columns of the first row matching pred(rowObject). Returns false if none.
async function updateWhere(tab, pred, updates) {
  const values = await readRaw(tab, true);
  const header = headerOf(values);
  const idx = values.findIndex((r, i) => i > 0 && pred(Object.fromEntries(header.map((h, j) => [h, r[j] ?? null]))));
  if (idx < 0) return false;
  const data = Object.entries(updates)
    .filter(([k]) => header.includes(k))
    .map(([k, v]) => ({
      range: `${q(tab)}!${colLetter(header.indexOf(k))}${idx + 1}`,
      values: [[v === null || v === undefined ? '' : v]],
    }));
  if (data.length)
    await api().spreadsheets.values.batchUpdate({
      spreadsheetId: spreadsheetId(),
      requestBody: { valueInputOption: 'USER_ENTERED', data },
    });
  cache.delete(tab);
  return true;
}

const updateById = (tab, id, updates) => updateWhere(tab, (r) => String(r.ID) === String(id), updates);

// Deletes all rows whose ID is in ids. Returns how many were deleted.
async function deleteByIds(tab, ids) {
  const want = new Set(ids.map(String));
  const values = await readRaw(tab, true);
  const idxs = [];
  values.forEach((r, i) => {
    if (i > 0 && want.has(String(r[0]))) idxs.push(i);
  });
  if (!idxs.length) return 0;
  if (sheetIds[tab] === undefined) await loadMeta();
  idxs.sort((a, b) => b - a); // bottom first so row numbers don't shift
  await api().spreadsheets.batchUpdate({
    spreadsheetId: spreadsheetId(),
    requestBody: {
      requests: idxs.map((i) => ({
        deleteDimension: { range: { sheetId: sheetIds[tab], dimension: 'ROWS', startIndex: i, endIndex: i + 1 } },
      })),
    },
  });
  cache.delete(tab);
  return idxs.length;
}

// A cell for batch(). Text is stored as text, so it is never read as a formula.
function cell(column, v) {
  if (v === '' || v === null || v === undefined) return {}; // clears the cell
  if (DATE_COLUMNS.has(column))
    return {
      userEnteredValue: { numberValue: isoToSerial(v) },
      userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'yyyy-mm-dd' } },
    };
  return { userEnteredValue: typeof v === 'number' ? { numberValue: v } : { stringValue: String(v) } };
}

// Several changes, across tabs, saved together: either all of them happen or none.
// ops: [{ tab, update: [{ id, set: {column: value} }], remove: [ids], append: [rows] }], one per tab.
async function batch(ops) {
  const requests = [];
  for (const { tab, update = [], remove = [], append = [] } of ops) {
    const values = await readRaw(tab, true);
    if (sheetIds[tab] === undefined) await loadMeta();
    const sheetId = sheetIds[tab];
    const header = headerOf(values);
    const rowOf = new Map(values.map((r, i) => [String(r[0]), i]).filter(([id, i]) => i > 0 && id));
    for (const { id, set } of update) {
      const rowIndex = rowOf.get(String(id));
      if (rowIndex === undefined) throw new Error(`Row ${id} not found in ${tab}`);
      for (const [column, v] of Object.entries(set))
        requests.push({
          updateCells: {
            start: { sheetId, rowIndex, columnIndex: header.indexOf(column) },
            rows: [{ values: [cell(column, v)] }],
            fields: 'userEnteredValue,userEnteredFormat.numberFormat',
          },
        });
    }
    // Neighbouring rows go in one request; bottom first so row numbers don't shift.
    const idxs = remove.map((id) => rowOf.get(String(id))).filter((i) => i !== undefined).sort((a, b) => b - a);
    for (let i = 0; i < idxs.length; ) {
      const end = idxs[i] + 1;
      let start = idxs[i];
      while (idxs[++i] === start - 1) start = idxs[i];
      requests.push({ deleteDimension: { range: { sheetId, dimension: 'ROWS', startIndex: start, endIndex: end } } });
    }
    let id = values.slice(1).reduce((m, r) => Math.max(m, Number(r[0]) || 0), 0);
    if (append.length)
      requests.push({
        appendCells: {
          sheetId,
          rows: append.map((o) => {
            const row = { ...o, ID: ++id };
            return { values: header.map((h) => cell(h, row[h])) };
          }),
          fields: 'userEnteredValue,userEnteredFormat.numberFormat',
        },
      });
  }
  if (requests.length) await api().spreadsheets.batchUpdate({ spreadsheetId: spreadsheetId(), requestBody: { requests } });
  ops.forEach((o) => cache.delete(o.tab));
}

const deleteById = async (tab, id) => (await deleteByIds(tab, [id])) > 0;

// Attributes tab has four side-by-side lists, so it is read by column.
async function readAttributes() {
  const v = await readRaw('Attributes');
  const col = (c, from) => v.slice(from).map((r) => (r[c] == null ? '' : String(r[c]).trim())).filter(Boolean);
  const types = v
    .slice(2)
    .filter((r) => r[0] != null && String(r[0]).trim())
    .map((r) => ({
      name: String(r[0]).trim(),
      dr_cr: String(r[1] || '').trim(),
      category: String(r[2] || '').trim(),
    }));
  return { types, banks: col(4, 1), statuses: col(6, 1), investTypes: col(8, 1) };
}

// Turns a Google/setup error into a plain-English problem + fix, for showing in the app.
function explainError(e) {
  const msg = String((e && (e.message || e)) || '');
  const code = e && (e.code || e.status || (e.response && e.response.status));
  let email = '';
  try {
    const raw = envLike('GOOGLE_SERVICE_ACCOUNT_JSON') || '';
    const t = raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
    email = JSON.parse(t).client_email || '';
  } catch (_) {}
  const names = Object.keys(process.env)
    .filter((k) => /^[A-Z_][A-Z0-9_ ]*$/i.test(k) && !/^(PATH|HOME|HOSTNAME|PWD|SHLVL|TERM|LANG|NODE_|NPM_|npm_|RENDER|IS_PULL|PORT|_)/i.test(k))
    .join(', ');
  if (/SHEET_ID is not set/.test(msg))
    return {
      problem: 'The SHEET_ID setting is missing.',
      fix: `In Render → your service → Environment, add a variable named exactly SHEET_ID with your sheet's ID, click Save, then redeploy. Settings the app can see now: ${names || 'none'}.`,
    };
  if (/GOOGLE_SERVICE_ACCOUNT_JSON is not set/.test(msg))
    return { problem: 'The GOOGLE_SERVICE_ACCOUNT_JSON setting is missing.', fix: 'Paste the whole contents of the service account .json key file into GOOGLE_SERVICE_ACCOUNT_JSON in Render → Environment.' };
  if (e instanceof SyntaxError || /Unexpected token|JSON/.test(msg) && !code)
    return { problem: 'GOOGLE_SERVICE_ACCOUNT_JSON is not valid.', fix: 'Open the .json key file in Notepad, copy everything from the first { to the last }, and paste it again.' };
  if (/has not been used in project|is disabled|SERVICE_DISABLED/i.test(msg))
    return { problem: 'The Google Sheets API is not turned on.', fix: 'In Google Cloud, search "Google Sheets API" and click Enable. Wait a minute, then reload.' };
  if (String(code) === '403' || /permission|PERMISSION_DENIED/i.test(msg))
    return { problem: 'The app is not allowed to open your Google Sheet.', fix: `Open the sheet → Share → add ${email || 'the service account email'} as Editor.` };
  if (String(code) === '404' || /Requested entity was not found/i.test(msg)) {
    let used = '';
    try { const id = spreadsheetId(); used = ` The app is using "${id.slice(0, 6)}…${id.slice(-4)}" (${id.length} characters; it should be 44).`; } catch (_) {}
    used += ` Google said: ${msg.slice(0, 120)}`;
    return { problem: 'Google can\'t find a sheet with that SHEET_ID.', fix: `Check SHEET_ID in Render: it is the long code between /d/ and /edit in the sheet's web address.${used}` };
  }
  if (/invalid_grant|private key|DECODER|PEM/i.test(msg))
    return { problem: 'The service account key was rejected.', fix: 'Create a new JSON key for the service account and paste it into GOOGLE_SERVICE_ACCOUNT_JSON.' };
  if (/Unable to parse range/i.test(msg))
    return { problem: 'A tab is missing from your Google Sheet.', fix: 'Restart the app (Render → Manual Deploy) and it will add missing tabs.' };
  return { problem: 'Could not talk to Google Sheets.', fix: `Google said: ${msg.slice(0, 200)}` };
}

module.exports = {
  explainError,
  spreadsheetId,
  ensureSetup,
  readTab,
  appendRow,
  appendRows,
  updateById,
  updateWhere,
  deleteById,
  deleteByIds,
  batch,
  readAttributes,
  nextId,
  serialToIso,
  TABS,
};
