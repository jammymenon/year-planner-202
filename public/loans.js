// "Ongoing Loans" page: loan list, EMI schedule and what-if.
// Uses the helpers in views/dashboard.html ($, api, toast, INR, ...) and escHtml from my-year.js.
let _loans = null;      // list of loans
let _loan = null;       // the open loan: { loan, emis }, or null on the list
let _loansToday = "";
let _editingLoan = null;
let _whatIf = null;     // the what-if on screen, ready to apply
const _loanCharts = [];

const LOAN_TYPES = ["Home Loan", "Car Loan", "Personal Loan", "Education Loan", "Business Loan", "Gold Loan", "Two-Wheeler Loan", "Other"];
const loanDate = iso => iso ? new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—";
const loanTime = n => [n >= 12 ? `${Math.floor(n / 12)}y` : "", n % 12 || !n ? `${n % 12}m` : ""].filter(Boolean).join(" ");
const emiCount = n => `${n} EMI${n === 1 ? "" : "s"}`;

async function loadLoans() {
  try {
    const d = await api("GET", "/api/loans");
    _loans = d.loans;
    _loansToday = d.today;
    renderLoans();
    if (_loan) {
      if (_loans.some(l => l.id === _loan.loan.id)) await openLoan(_loan.loan.id, false);
      else closeLoan();
    }
  } catch (e) { toast(e.message, "error"); }
}

// ── List ─────────────────────────────────────────────────────────────────────
function loanPill(l) {
  const [text, bg, fg] = l.problem ? ["Check details", "#f8d7da", "#721c24"]
    : !l.left ? ["Closed", "#e2e8f0", "#4a5568"]
    : l.overdue ? [`${l.overdue} overdue`, "#f8d7da", "#721c24"]
    : ["Up to date", "#d4edda", "#155724"];
  return `<span class="goal-pill" style="background:${bg};color:${fg}">${text}</span>`;
}

const loanBar = l => `<div class="goal-bar" role="progressbar" aria-label="EMIs paid" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${l.percent}">
  <div style="width:${l.percent}%;background:var(--green)"></div></div>
  <div class="text-muted" style="font-size:12px">${l.paid} of ${emiCount(l.total)} paid</div>`;

const loanFacts = facts => `<div class="ln-facts">${facts.map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join("")}</div>`;

function renderLoans() {
  const open = _loans.filter(l => l.left);
  const sum = k => open.reduce((s, l) => s + l[k], 0);
  const late = open.filter(l => l.overdue).length;
  const kpi = (label, value, sub, color) => `<div class="col-6 col-md"><div class="kpi-card h-100" style="border-color:${color}">
    <div class="kpi-label">${label}</div><div class="kpi-value">${value}</div><div class="kpi-sub">${sub}</div></div></div>`;
  $("ln-kpis").innerHTML = !_loans.length ? "" :
    kpi("Total outstanding", INR(sum("outstanding")), `${open.length} ongoing loan${open.length === 1 ? "" : "s"}`, "var(--red)") +
    kpi("EMIs every month", INR(sum("emi")), "across all loans", "var(--blue)") +
    kpi("Interest still to pay", INR(sum("interestLeft")), "if nothing changes", "var(--orange)") +
    kpi("Overdue", late, late ? `loan${late === 1 ? "" : "s"} with unpaid past EMIs` : "all up to date", late ? "var(--red)" : "var(--green)");
  $("ln-cards").innerHTML = _loans.length ? _loans.map(l => `<div class="col-md-6 col-xl-4"><div class="chart-card h-100 d-flex flex-column">
      <div class="d-flex justify-content-between align-items-start gap-2">
        <div><div class="goal-name">${escHtml(l.lender)}</div>
          <div class="text-muted" style="font-size:12px">${escHtml(l.type)} · ${l.rate}% ${escHtml(l.rateType)}</div></div>
        ${loanPill(l)}
      </div>
      ${l.problem ? `<div class="my-3" style="font-size:13px">${escHtml(l.problem)}</div>` : loanFacts([
        ["Outstanding", INR(l.outstanding)], ["EMI", INR(l.emi)], ["Time left", loanTime(l.left)],
        ["Next due", loanDate(l.nextDue)], ["Last EMI", loanDate(l.lastDue)]]) + loanBar(l)}
      <div class="d-flex gap-2 mt-auto pt-3">
        ${l.problem ? "" : `<button class="btn btn-navy btn-sm" onclick="openLoan(${Number(l.id)})">Open</button>`}
        ${l.left ? `<button class="btn btn-sm btn-outline-secondary" onclick="openLoan(${Number(l.id)}, true, true)">What if…</button>` : ""}
        <button class="btn btn-sm btn-link ms-auto" onclick="openLoanModal(${Number(l.id)})">Edit</button>
      </div>
    </div></div>`).join("")
    : `<div class="col-12"><div class="chart-card text-muted" style="font-size:14px">No loans yet. Add one to see its EMI schedule and what's left to pay.</div></div>`;
}

// ── One loan ─────────────────────────────────────────────────────────────────
async function openLoan(id, fresh = true, toWhatIf = false) {
  try {
    showLoan(await api("GET", `/api/loans/${id}`), fresh);
    if (toWhatIf) $("ln-whatif").scrollIntoView({ block: "center" });
    else if (fresh) window.scrollTo(0, 0);
  } catch (e) { toast(e.message, "error"); }
}

function closeLoan() {
  _loan = null;
  $("ln-detail").hidden = true;
  $("ln-list").hidden = false;
  if (_loans) renderLoans();
}

// Shows a loan the server just sent, and keeps the list in step with it.
function showLoan(d, fresh) {
  _loan = d;
  const l = d.loan;
  const i = _loans.findIndex(x => x.id === l.id);
  if (i >= 0) _loans[i] = l;
  $("ln-list").hidden = true;
  $("ln-detail").hidden = false;
  const history = l.changes ? l.changes.split("\n") : [];
  $("ln-head").innerHTML = `
    <div class="d-flex justify-content-between align-items-start gap-2">
      <div><div class="goal-name" style="font-size:18px">${escHtml(l.lender)}</div>
        <div class="text-muted" style="font-size:12px">${[l.type, `${l.rateType} rate`, l.account && `Account ${l.account}`, `Started ${loanDate(l.start)}`, l.notes].filter(Boolean).map(escHtml).join(" · ")}</div></div>
      <div class="text-nowrap">${loanPill(l)}<button class="btn btn-sm btn-link" onclick="openLoanModal(${Number(l.id)})">Edit</button></div>
    </div>
    ${loanFacts([["Outstanding", INR(l.outstanding)], ["Loan amount", INR(l.principal)], ["EMI", INR(l.emi)], ["Interest rate", `${l.rate}%`],
      ["Time left", loanTime(l.left)], ["Next due", loanDate(l.nextDue)], ["Last EMI", loanDate(l.lastDue)], ["Interest still to pay", INR(l.interestLeft)]])}
    ${loanBar(l)}
    ${history.length ? `<details class="mt-2" style="font-size:13px"><summary>Changes made (${history.length})</summary>
      <ul class="ln-history">${history.map(h => `<li>${escHtml(h)}</li>`).join("")}</ul></details>` : ""}`;
  $("ln-whatif").style.display = l.left ? "" : "none";
  $("ln-charts").style.display = d.emis.length ? "" : "none";
  $("ln-pay-past").style.display = l.overdue ? "" : "none";
  $("ln-pay-past").textContent = `Mark ${emiCount(l.overdue)} due so far as paid`;
  if (fresh) {
    $("ln-filter").value = l.left ? "unpaid" : "all";
    $("ln-wi-value").value = "";
    onWhatIfType();
  }
  clearWhatIf();
  const next = d.emis.find(e => e.status !== "Paid" && e.due >= _loansToday);
  $("ln-wi-date").value = next ? next.due : l.nextDue;
  renderSchedule();
  if (d.emis.length) renderLoanCharts();
}

function renderSchedule() {
  const f = $("ln-filter").value;
  const rows = _loan.emis.filter(e => f === "all" || (e.status === "Paid") === (f === "paid"));
  $("ln-schedule").innerHTML = rows.length ? rows.map(e => {
    const paid = e.status === "Paid", late = !paid && e.due < _loansToday;
    return `<tr class="${paid ? "ln-paid" : late ? "ln-overdue" : ""}">
      <td><input type="checkbox" ${paid ? "checked" : ""} aria-label="EMI ${e.no} paid" onchange="toggleEmi(${e.no}, this)"></td>
      <td>${e.no}</td><td>${loanDate(e.due)}${late ? ' <b style="color:var(--red)">Overdue</b>' : ""}</td>
      <td class="text-end"><b>${INR(e.emi)}</b></td><td class="text-end">${INR(e.principal)}</td><td class="text-end">${INR(e.interest)}</td>
      <td class="text-end">${INR(e.closing)}</td><td>${e.paidOn ? loanDate(e.paidOn) : ""}</td></tr>`;
  }).join("") : `<tr><td colspan="8" class="text-muted">No EMIs to show.</td></tr>`;
}

async function toggleEmi(no, box) {
  const id = _loan.loan.id, paid = box.checked;
  box.disabled = true;
  try {
    const d = await api("POST", `/api/loans/${id}/emi/${no}`, { paid });
    toast(paid ? `EMI ${no} marked as paid` : `EMI ${no} marked as unpaid`);
    if (_loan && _loan.loan.id === id) showLoan(d);
  } catch (e) { toast(e.message, "error"); box.checked = !paid; box.disabled = false; }
}

async function payPastEmis() {
  const btn = $("ln-pay-past");
  btn.disabled = true;
  try {
    showLoan(await api("POST", `/api/loans/${_loan.loan.id}/pay-past`));
    toast("Past EMIs marked as paid");
  } catch (e) { toast(e.message, "error"); }
  btn.disabled = false;
}

function renderLoanCharts() {
  _loanCharts.splice(0).forEach(c => c.destroy());
  const emis = _loan.emis;
  const short = v => v >= 1e7 ? `₹${+(v / 1e7).toFixed(1)}Cr` : v >= 1e5 ? `₹${+(v / 1e5).toFixed(1)}L` : v >= 1000 ? `₹${Math.round(v / 1000)}k` : `₹${v}`;
  const tip = { callbacks: { label: c => ` ${c.dataset.label}: ${INR(c.raw)}` } };
  const opts = (stacked, legend) => ({
    responsive: true, maintainAspectRatio: false, interaction: { mode: "index", intersect: false },
    plugins: { legend: { display: legend, position: "bottom", labels: { boxWidth: 12 } }, tooltip: tip },
    scales: { x: { stacked, grid: { display: false }, ticks: { maxTicksLimit: 8, maxRotation: 0 } }, y: { stacked, beginAtZero: true, ticks: { callback: short, maxTicksLimit: 6 } } },
  });
  const month = iso => new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { month: "short", year: "2-digit" });
  _loanCharts.push(new Chart($("ln-chart-balance"), {
    type: "line",
    data: { labels: emis.map(e => month(e.due)), datasets: [{ label: "Balance", data: emis.map(e => e.closing),
      borderColor: "#2E75B6", backgroundColor: "rgba(46,117,182,.1)", borderWidth: 2, pointRadius: 0, fill: true }] },
    options: opts(false, false),
  }));
  const years = {};
  emis.forEach(e => {
    const y = years[e.due.slice(0, 4)] ||= { principal: 0, interest: 0 };
    y.principal += e.principal;
    y.interest += e.interest;
  });
  _loanCharts.push(new Chart($("ln-chart-split"), {
    type: "bar",
    data: { labels: Object.keys(years), datasets: [
      { label: "Principal", data: Object.values(years).map(y => y.principal), backgroundColor: "#2E75B6" },
      { label: "Interest", data: Object.values(years).map(y => y.interest), backgroundColor: "#ED7D31" }] },
    options: opts(true, true),
  }));
}

// ── What if ──────────────────────────────────────────────────────────────────
const WHAT_IF = {
  part: { label: "Amount (₹)", modes: [["tenure", "Finish sooner"], ["emi", "Lower the EMI"]] },
  emi:  { label: "Extra a month (₹)", modes: null },
  rate: { label: "New rate (%)", modes: [["emi", "Change the EMI"], ["tenure", "Change the end date"]] },
};

function onWhatIfType() {
  const t = WHAT_IF[$("ln-wi-type").value];
  $("ln-wi-label").textContent = t.label;
  $("ln-wi-value").value = "";
  $("ln-wi-mode-box").style.display = t.modes ? "" : "none";
  $("ln-wi-mode").innerHTML = (t.modes || []).map(([v, l]) => `<option value="${v}">${l}</option>`).join("");
}

function clearWhatIf() {
  _whatIf = null;
  $("ln-wi-result").innerHTML = "";
}

async function runWhatIf() {
  const date = $("ln-wi-date").value;
  const emi = date && _loan.emis.find(e => e.due >= date && e.status !== "Paid");
  if (!emi) { toast("There is no unpaid EMI on or after that date.", "error"); return; }
  const id = _loan.loan.id;
  const body = { type: $("ln-wi-type").value, value: $("ln-wi-value").value, mode: $("ln-wi-mode").value, from: emi.no };
  clearWhatIf();
  const mine = _whatIf = { id, body };
  $("ln-wi-go").disabled = true;
  try {
    const r = await api("POST", `/api/loans/${id}/whatif`, body);
    if (_whatIf === mine) renderWhatIf(r); // still the same question on screen
  } catch (e) { toast(e.message, "error"); }
  $("ln-wi-go").disabled = false;
}

function renderWhatIf(r) {
  const saved = r.interestSaved, fewer = r.leftBefore - r.leftAfter;
  const line = (label, a, b) => `<tr><td>${label}</td><td class="text-end">${a}</td><td class="text-end"><b>${b}</b></td></tr>`;
  $("ln-wi-result").innerHTML = `
    <div class="mt-3 p-3" style="background:#f7fafc;border-radius:8px">
      <div style="font-size:16px;font-weight:bold;color:${saved >= 0 ? "#155724" : "#721c24"}">
        ${saved >= 0 ? `You save ${INR(saved)} in interest` : `You pay ${INR(saved)} more interest`}${fewer ? ` and finish ${loanTime(Math.abs(fewer))} ${fewer > 0 ? "sooner" : "later"}` : ""}</div>
      <table class="table table-sm mt-2 mb-2" style="font-size:13px;max-width:460px">
        <thead><tr><th>From ${loanDate(r.due)}</th><th class="text-end">Now</th><th class="text-end">After</th></tr></thead>
        <tbody>${line("EMI", INR(r.emiBefore), r.leftAfter ? INR(r.emiAfter) : "—")}
          ${r.rateBefore !== r.rateAfter ? line("Interest rate", `${r.rateBefore}%`, `${r.rateAfter}%`) : ""}
          ${line("EMIs left", r.leftBefore, r.leftAfter)}
          ${line("Last EMI", loanDate(r.endBefore), r.leftAfter ? loanDate(r.endAfter) : "Loan closed")}</tbody>
      </table>
      <button class="btn btn-success btn-sm" onclick="applyWhatIf(this)">Apply to this loan</button>
      <button class="btn btn-sm btn-link" onclick="clearWhatIf()">Discard</button>
    </div>`;
}

async function applyWhatIf(btn) {
  if (btn.textContent !== "Tap again to apply") { // it replaces the schedule, so ask once more
    btn.textContent = "Tap again to apply";
    setTimeout(() => { btn.textContent = "Apply to this loan"; }, 3000);
    return;
  }
  btn.disabled = true;
  try {
    const d = await api("POST", `/api/loans/${_whatIf.id}/apply`, _whatIf.body);
    toast("Loan updated");
    showLoan(d, true);
  } catch (e) { toast(e.message, "error"); btn.disabled = false; }
}

// ── Add / edit ───────────────────────────────────────────────────────────────
const modalLoan = () => bootstrap.Modal.getOrCreateInstance($("modal-loan"));

function openLoanModal(id) {
  const l = _editingLoan = (_loans || []).find(x => x.id === id) || null;
  const locked = !!l && l.termsLocked;
  $("modal-loan-title").textContent = l ? "Edit loan" : "Add loan";
  $("ln-delete").style.display = l ? "" : "none";
  $("ln-terms-note").style.display = locked ? "" : "none";
  document.querySelectorAll("#modal-loan .ln-term").forEach(el => { el.style.display = locked ? "none" : ""; });
  const types = l && !LOAN_TYPES.includes(l.type) ? [...LOAN_TYPES, l.type] : LOAN_TYPES;
  $("ln-type").innerHTML = types.map(t => `<option>${escHtml(t)}</option>`).join("");
  $("ln-lender").value = l ? l.lender : "";
  $("ln-type").value = l ? l.type : "Home Loan";
  $("ln-rate-type").value = l ? l.rateType : "Fixed";
  $("ln-principal").value = l ? l.principal : "";
  $("ln-rate").value = l ? l.rate : "";
  $("ln-tenure").value = l ? l.tenure : "";
  $("ln-emi").value = l && l.emi ? l.emi : "";
  $("ln-start").value = l ? l.start : _loansToday;
  $("ln-account").value = l ? l.account : "";
  $("ln-notes").value = l ? l.notes : "";
  showAutoEmi();
  modalLoan().show();
}

function showAutoEmi() {
  const p = Number($("ln-principal").value), r = Number($("ln-rate").value) / 1200, n = Number($("ln-tenure").value);
  const emi = r ? p * r / (1 - (1 + r) ** -n) : p / n;
  $("ln-emi").placeholder = p > 0 && n > 0 && $("ln-rate").value !== "" ? `Auto: ${INR(emi)}` : "Blank = worked out";
}

async function saveLoan() {
  const body = {
    lender: $("ln-lender").value, type: $("ln-type").value, rateType: $("ln-rate-type").value,
    principal: $("ln-principal").value, rate: $("ln-rate").value, tenure: $("ln-tenure").value, emi: $("ln-emi").value,
    start: $("ln-start").value, account: $("ln-account").value, notes: $("ln-notes").value,
  };
  $("ln-save").disabled = true;
  try {
    if (_editingLoan) await api("PUT", `/api/loans/${_editingLoan.id}`, body);
    else await api("POST", "/api/loans", body);
    modalLoan().hide();
    toast("Loan saved");
    loadLoans();
  } catch (e) { toast(e.message, "error"); }
  $("ln-save").disabled = false;
}

async function deleteLoan() {
  const btn = $("ln-delete");
  if (btn.textContent === "Delete") { // ask once more on the same button
    btn.textContent = "Tap again to delete";
    setTimeout(() => { btn.textContent = "Delete"; }, 3000);
    return;
  }
  btn.textContent = "Delete";
  btn.disabled = true;
  try {
    await api("DELETE", `/api/loans/${_editingLoan.id}`);
    modalLoan().hide();
    toast("Loan deleted");
    closeLoan();
    loadLoans();
  } catch (e) { toast(e.message, "error"); }
  btn.disabled = false;
}

// Sheets for the page's "Download Excel" button: the open loan, or all loans.
function loanSheets() {
  const summary = [["Loan", "Type", "Account number", "Loan amount", "Outstanding", "Interest rate %", "Rate type", "EMI", "Started",
    "EMIs paid", "EMIs left", "Next due", "Last EMI", "Interest still to pay", "Overdue EMIs", "Notes", "Changes"],
    ...(_loan ? [_loan.loan] : _loans).map(l => [l.lender, l.type, l.account, l.principal, l.outstanding, l.rate, l.rateType, l.emi, l.start,
      l.paid, l.left, l.nextDue, l.lastDue, l.interestLeft, l.overdue, l.notes, l.changes])];
  if (!_loan) return [["Loans", summary]];
  return [["Loan", summary], ["Schedule", [["EMI #", "Due date", "Opening balance", "Rate %", "EMI", "Principal", "Interest", "Balance after", "Status", "Paid on", "Notes"],
    ..._loan.emis.map(e => [e.no, e.due, e.opening, e.rate, e.emi, e.principal, e.interest, e.closing, e.status, e.paidOn, e.notes])]]];
}
