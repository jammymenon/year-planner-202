// All reading and writing of the Google Sheet lives here.
const { google } = require('googleapis');
const schema = require('./schema.json'); // column headers for each tab

const TABS = ['Actuals', 'Budget', 'Attributes', 'Investments', 'InvestTracker', 'CashFlow'];
const DATE_TABS = ['Actuals', 'InvestTracker', 'CashFlow'];
const CACHE_MS = 15 * 1000;

let sheetsApi;
let sheetIds = {}; // tab name -> numeric sheetId
const cache = new Map(); // tab name -> { at, values }

function spreadsheetId() {
  if (!process.env.SHEET_ID) throw new Error('SHEET_ID is not set');
  return process.env.SHEET_ID.trim();
}

function api() {
  if (sheetsApi) return sheetsApi;
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is not set');
  const text = raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
  const creds = JSON.parse(text);
  const auth = new google.auth.GoogleAuth({
    credentials: creds,
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });
  sheetsApi = google.sheets({ version: 'v4', auth });
  return sheetsApi;
}

const q = (tab) => `'${tab}'`;

// Creates any missing tab with its header row. (Your data lives only in the sheet.)
async function ensureSetup() {
  const s = api();
  const meta = await s.spreadsheets.get({ spreadsheetId: spreadsheetId() });
  for (const sh of meta.data.sheets) sheetIds[sh.properties.title] = sh.properties.sheetId;

  const missing = TABS.filter((t) => !(t in sheetIds));
  if (!missing.length) return [];

  const res = await s.spreadsheets.batchUpdate({
    spreadsheetId: spreadsheetId(),
    requestBody: { requests: missing.map((title) => ({ addSheet: { properties: { title } } })) },
  });
  for (const r of res.data.replies) {
    const p = r.addSheet.properties;
    sheetIds[p.title] = p.sheetId;
  }

  await s.spreadsheets.values.batchUpdate({
    spreadsheetId: spreadsheetId(),
    requestBody: {
      valueInputOption: 'RAW',
      data: missing.map((t) => ({
        range: `${q(t)}!A1`,
        values: [schema[t]],
      })),
    },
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
    fmt.push({
      repeatCell: {
        range: { sheetId: id, startRowIndex: 0, endRowIndex: 1 },
        cell: { userEnteredFormat: { textFormat: { bold: true } } },
        fields: 'userEnteredFormat.textFormat.bold',
      },
    });
    if (DATE_TABS.includes(t)) {
      fmt.push({
        repeatCell: {
          range: { sheetId: id, startRowIndex: 1, startColumnIndex: 1, endColumnIndex: 2 },
          cell: { userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'yyyy-mm-dd' } } },
          fields: 'userEnteredFormat.numberFormat',
        },
      });
    }
  }
  // Remove the blank default "Sheet1" if it is the only other tab.
  if (sheetIds.Sheet1 !== undefined && Object.keys(sheetIds).length === TABS.length + 1) {
    fmt.push({ deleteSheet: { sheetId: sheetIds.Sheet1 } });
    delete sheetIds.Sheet1;
  }
  await s.spreadsheets.batchUpdate({ spreadsheetId: spreadsheetId(), requestBody: { requests: fmt } });
  return missing;
}

// Adds many rows at once (used when copying a budget to a new year).
async function appendRows(tab, objs) {
  const values = await readRaw(tab);
  const header = values[0];
  let id = values.slice(1).reduce((m, r) => Math.max(m, Number(r[0]) || 0), 0);
  const rows = objs.map((o) => {
    const row = { ...o, ID: ++id };
    return header.map((h) => (row[h] === undefined || row[h] === null ? '' : row[h]));
  });
  if (!rows.length) return 0;
  await api().spreadsheets.values.append({
    spreadsheetId: spreadsheetId(),
    range: `${q(tab)}!A1`,
    valueInputOption: 'USER_ENTERED',
    insertDataOption: 'INSERT_ROWS',
    requestBody: { values: rows },
  });
  cache.delete(tab);
  return rows.length;
}

async function readRaw(tab) {
  const hit = cache.get(tab);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.values;
  const res = await api().spreadsheets.values.get({
    spreadsheetId: spreadsheetId(),
    range: `${q(tab)}!A:Z`,
    valueRenderOption: 'UNFORMATTED_VALUE',
    dateTimeRenderOption: 'FORMATTED_STRING',
  });
  const values = res.data.values || [];
  cache.set(tab, { at: Date.now(), values });
  return values;
}

// Returns rows as objects keyed by the header row.
async function readTab(tab) {
  const values = await readRaw(tab);
  if (!values.length) return [];
  const header = values[0].map((h) => String(h).trim());
  return values
    .slice(1)
    .filter((r) => r.some((v) => v !== '' && v != null))
    .map((r) => {
      const o = {};
      header.forEach((h, i) => {
        if (h) o[h] = r[i] === undefined ? '' : r[i];
      });
      return o;
    });
}

async function appendRow(tab, obj) {
  const values = await readRaw(tab);
  const header = values[0];
  const maxId = values.slice(1).reduce((m, r) => Math.max(m, Number(r[0]) || 0), 0);
  const row = { ...obj, ID: maxId + 1 };
  await api().spreadsheets.values.append({
    spreadsheetId: spreadsheetId(),
    range: `${q(tab)}!A1`,
    valueInputOption: 'USER_ENTERED',
    insertDataOption: 'INSERT_ROWS',
    requestBody: { values: [header.map((h) => (row[h] === undefined || row[h] === null ? '' : row[h]))] },
  });
  cache.delete(tab);
  return row;
}

async function deleteById(tab, id) {
  cache.delete(tab);
  const values = await readRaw(tab);
  const idx = values.findIndex((r, i) => i > 0 && String(r[0]) === String(id));
  if (idx < 0) return false;
  if (sheetIds[tab] === undefined) await ensureSetup();
  await api().spreadsheets.batchUpdate({
    spreadsheetId: spreadsheetId(),
    requestBody: {
      requests: [
        { deleteDimension: { range: { sheetId: sheetIds[tab], dimension: 'ROWS', startIndex: idx, endIndex: idx + 1 } } },
      ],
    },
  });
  cache.delete(tab);
  return true;
}

// Attributes tab has four side-by-side lists, so it is read by column.
async function readAttributes() {
  const v = await readRaw('Attributes');
  const col = (c, from) =>
    v.slice(from).map((r) => (r[c] == null ? '' : String(r[c]).trim())).filter(Boolean);
  const types = v
    .slice(2)
    .filter((r) => r[0])
    .map((r) => ({ type: String(r[0]).trim(), drcr: String(r[1] || '').trim(), category: String(r[2] || '').trim() }));
  return { types, banks: col(4, 1), statuses: col(6, 1), investTypes: col(8, 1) };
}

module.exports = { ensureSetup, readTab, appendRow, appendRows, deleteById, readAttributes, TABS };
