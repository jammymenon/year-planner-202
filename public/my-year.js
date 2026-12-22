// "My Year" page and the one-line summary on the Dashboard.
// Uses the helpers in views/dashboard.html ($, api, toast, INR, attrs, ...).
let _myYear = null;
let _editingGoal = null;

const GOAL_TYPES = {
  invest:  { label: "Invest", icon: "bi-graph-up-arrow", category: "Investment", all: "All investments", verb: "invested",
             help: "Fills in from your paid investment entries in Actuals." },
  debt:    { label: "Pay down a loan", icon: "bi-house-check", category: "Loan", all: "All loans", verb: "paid",
             help: "Fills in from your paid loan entries in Actuals. EMIs include interest." },
  savings: { label: "Pay back my savings", icon: "bi-piggy-bank", verb: "repaid",
             help: "Fills in from your paid “Repay Savings” entries." },
  limit:   { label: "Keep spending under a limit", icon: "bi-shield-check", category: "Expense", all: "All expenses", verb: "spent",
             help: "Fills in from your paid expense entries in Actuals." },
  custom:  { label: "Something else", icon: "bi-star", verb: "done",
             help: "For example an emergency fund. You update the amount yourself." },
};
const GOAL_STATUS = {
  done:     { label: "Done",         bg: "#d4edda", fg: "#155724", bar: "#70AD47" },
  on_track: { label: "On track",     bg: "#d4edda", fg: "#155724", bar: "#70AD47" },
  behind:   { label: "Behind",       bg: "#fff3cd", fg: "#7a5b00", bar: "#FFC000" },
  over:     { label: "Over limit",   bg: "#f8d7da", fg: "#721c24", bar: "#C00000" },
  missed:   { label: "Not reached",  bg: "#f8d7da", fg: "#721c24", bar: "#C00000" },
  upcoming: { label: "Not started",  bg: "#e2e8f0", fg: "#4a5568", bar: "#2E75B6" },
};
const escHtml = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));

function goalStatusLabel(g) {
  if (g.type === "limit" && g.status === "behind") return "Spending fast";
  if (g.type === "limit" && g.status === "done") return "Kept";
  return GOAL_STATUS[g.status].label;
}

// ── Dashboard line ───────────────────────────────────────────────────────────
async function loadYearLine() {
  const el = $("year-line");
  try {
    const d = await api("GET", "/api/my-year");
    const n = d.goals.length;
    const goals = !n ? "" : d.started ? `${d.onTrack} of ${n} goals on track` : `${n} goal${n > 1 ? "s" : ""} set`;
    el.innerHTML = `<i class="bi bi-flag" style="color:var(--orange)"></i>` +
      (d.theme || n
        ? `<b>${escHtml(d.theme || `My ${d.year}`)}</b>${goals ? `<span>· ${goals}</span>` : ""}`
        : `<span>Set your theme and goals for ${d.year}</span>`) +
      `<i class="bi bi-chevron-right" style="font-size:11px"></i>`;
    el.style.display = "flex";
  } catch (e) { el.style.display = "none"; } // the dashboard works without it
}

// ── Page ─────────────────────────────────────────────────────────────────────
async function loadMyYear(goalsOnly = false) {
  const sel = $("my-year");
  const wanted = sel.value;
  try {
    const d = await api("GET", `/api/my-year${wanted ? `?year=${wanted}` : ""}`);
    if (sel.value !== wanted) return; // another year was picked while this one loaded
    _myYear = d;
    if (!sel.options.length) populateSelect("my-year", (attrs.years || []).map(y => ({v:y, l:y})), false);
    sel.value = d.year;
    renderGoals();
    if (goalsOnly) return; // keep a theme or check-in that is still being typed
    renderTheme(false);
    renderCheckins();
  } catch (e) { toast(e.message, "error"); }
}

function renderTheme(editing) {
  const d = _myYear;
  if (d.theme && !editing) {
    $("my-theme-card").innerHTML = `
      <div class="d-flex justify-content-between align-items-start gap-2">
        <div style="min-width:0"><div class="kpi-label">Theme for ${d.year}</div><div id="my-theme">${escHtml(d.theme)}</div></div>
        <button class="btn btn-sm btn-link" onclick="renderTheme(true)">Edit</button>
      </div>
      ${d.why ? `<div class="text-muted" style="font-size:14px;overflow-wrap:anywhere">${escHtml(d.why)}</div>` : ""}`;
    return;
  }
  $("my-theme-card").innerHTML = `
    <form onsubmit="event.preventDefault(); saveTheme(this)">
      <label class="kpi-label" for="my-theme-in">Theme for ${d.year}</label>
      <input class="form-control mb-2" id="my-theme-in" maxlength="80" placeholder="A word or a line, e.g. Debt-light" value="${escHtml(d.theme)}">
      <label class="kpi-label" for="my-why-in">Why it matters to you (optional)</label>
      <input class="form-control mb-3" id="my-why-in" maxlength="300" value="${escHtml(d.why)}">
      <button class="btn btn-navy btn-sm">Save theme</button>
      ${editing ? '<button type="button" class="btn btn-sm btn-link" onclick="renderTheme(false)">Cancel</button>' : ""}
    </form>`;
}

async function saveTheme(form) {
  const body = { theme: $("my-theme-in").value.trim(), why: $("my-why-in").value.trim() };
  const btn = form.querySelector("button");
  btn.disabled = true;
  try {
    await api("PUT", `/api/my-year/${_myYear.year}`, body);
    Object.assign(_myYear, body);
    renderTheme(false);
    toast("Theme saved");
  } catch (e) { toast(e.message, "error"); btn.disabled = false; }
}

function goalHint(g) {
  const by = MONTH_NAMES[g.due], left = g.target - g.progress;
  const month = n => `${INR(n)} a month`;
  if (g.type === "limit") {
    if (g.status === "over") return `${INR(-left)} over the limit`;
    return g.monthsLeft ? `${month(Math.floor(left / g.monthsLeft))} left to spend until ${by}` : `Stayed ${INR(left)} under`;
  }
  if (g.status === "done") return "You reached this goal";
  if (g.status === "missed") return `${INR(left)} short at the end of ${by}`;
  return `${month(g.perMonth)} needed to finish by ${by}`;
}

function renderGoals() {
  const d = _myYear;
  $("my-add-goal").style.display = d.goals.length < d.maxGoals ? "" : "none";
  $("my-goals").innerHTML = d.goals.length ? d.goals.map(g => {
    const t = GOAL_TYPES[g.type], s = GOAL_STATUS[g.status];
    return `<div class="col-md-6"><div class="chart-card h-100">
      <div class="d-flex justify-content-between align-items-start gap-2">
        <div class="goal-name"><i class="bi ${t.icon} me-2"></i>${escHtml(g.name)}</div>
        <span class="goal-pill" style="background:${s.bg};color:${s.fg}">${goalStatusLabel(g)}</span>
      </div>
      <div class="goal-bar" role="progressbar" aria-label="${escHtml(g.name)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.min(g.percent, 100)}">
        <div style="width:${Math.min(g.percent, 100)}%;background:${s.bar}"></div></div>
      <div style="font-size:14px"><b>${INR(g.progress)}</b> of ${INR(g.target)} ${t.verb}</div>
      <div class="d-flex justify-content-between align-items-end gap-2">
        <div class="text-muted" style="font-size:12px">${goalHint(g)}${g.planned > 0 ? `<br>${INR(g.planned)} logged but not paid yet` : ""}</div>
        <button class="btn btn-sm btn-link p-0 text-nowrap" onclick="openGoalModal('${escHtml(g.id)}')">${g.type === "custom" ? "Update" : "Edit"}</button>
      </div>
    </div></div>`;
  }).join("") : `<div class="col-12"><div class="chart-card text-muted" style="font-size:14px">
      No goals for ${d.year} yet. Add up to ${d.maxGoals}, such as an amount to invest or a loan to pay down.</div></div>`;
}

function renderCheckins() {
  const d = _myYear;
  const names = ["Jan to Mar", "Apr to Jun", "Jul to Sep", "Oct to Dec"];
  $("my-checkins").innerHTML = d.checkins.map((note, i) => {
    const q = i + 1;
    return `<details class="my-quarter" ${q === d.currentQuarter ? "open" : ""}>
      <summary>${names[i]}<span id="my-q${q}-state">${note ? "Written" : ""}</span></summary>
      <textarea class="form-control my-2" id="my-q${q}" rows="3" maxlength="2000" aria-label="Check-in for ${names[i]}">${escHtml(note)}</textarea>
      <button class="btn btn-navy btn-sm" onclick="saveCheckin(${q}, this)">Save</button>
    </details>`;
  }).join("");
}

async function saveCheckin(q, btn) {
  const d = _myYear, note = $(`my-q${q}`).value.trim();
  btn.disabled = true;
  try {
    await api("PUT", `/api/my-year/${d.year}`, { [`q${q}`]: note });
    d.checkins[q - 1] = note;
    if (_myYear === d) $(`my-q${q}-state`).textContent = note ? "Written" : "";
    toast("Check-in saved");
  } catch (e) { toast(e.message, "error"); }
  btn.disabled = false;
}

// ── Add / edit a goal ────────────────────────────────────────────────────────
const modalGoal = () => bootstrap.Modal.getOrCreateInstance($("modal-goal"));

function openGoalModal(id) {
  const g = _myYear.goals.find(x => String(x.id) === String(id)) || null;
  _editingGoal = g;
  $("modal-goal-title").textContent = g ? "Edit goal" : `Add goal for ${_myYear.year}`;
  $("g-delete").style.display = g ? "" : "none";
  $("g-type").innerHTML = Object.entries(GOAL_TYPES).map(([k, t]) => `<option value="${k}">${t.label}</option>`).join("");
  $("g-type").value = g ? g.type : "invest";
  $("g-due").innerHTML = "";
  populateMonthSelect("g-due", false);
  $("g-due").value = g ? g.due : 12;
  $("g-name").value = g ? g.name : "";
  $("g-target").value = g ? g.target : "";
  $("g-saved").value = g && g.saved ? g.saved : "";
  onGoalTypeChange(g ? g.track : "");
  modalGoal().show();
}

function onGoalTypeChange(track = "") {
  const type = $("g-type").value, t = GOAL_TYPES[type];
  $("g-help").textContent = t.help;
  $("g-track-row").style.display = t.category ? "" : "none";
  $("g-saved-row").style.display = type === "custom" ? "" : "none";
  $("g-target-label").textContent = type === "limit" ? "Limit (₹)" : "Target (₹)";
  $("g-name").placeholder = type === "custom" ? "e.g. Emergency fund" : t.label;
  if (!t.category) return;
  const names = attrs.transaction_types.filter(x => x.category === t.category && x.dr_cr !== "CR").map(x => x.name);
  if (track && !names.includes(track)) names.push(track); // keep a type that was since renamed in the sheet
  $("g-track").innerHTML = "";
  populateSelect("g-track", names.map(n => ({v:n, l:n})), true, t.all);
  $("g-track").value = track;
}

async function saveGoal() {
  const type = $("g-type").value;
  const body = {
    year: _myYear.year, type, track: GOAL_TYPES[type].category ? $("g-track").value : "",
    name: $("g-name").value.trim() || (type === "custom" ? "" : GOAL_TYPES[type].label),
    target: $("g-target").value, due: $("g-due").value, saved: $("g-saved").value,
  };
  $("g-save").disabled = true;
  try {
    if (_editingGoal) await api("PUT", `/api/my-year/goals/${_editingGoal.id}`, body);
    else await api("POST", "/api/my-year/goals", body);
    modalGoal().hide();
    toast("Goal saved");
    loadMyYear(true);
  } catch (e) { toast(e.message, "error"); }
  $("g-save").disabled = false;
}

async function deleteGoal() {
  if ($("g-delete").textContent === "Delete") { // ask once more on the same button
    $("g-delete").textContent = "Tap again to delete";
    setTimeout(() => { $("g-delete").textContent = "Delete"; }, 3000);
    return;
  }
  $("g-delete").textContent = "Delete";
  try {
    await api("DELETE", `/api/my-year/goals/${_editingGoal.id}`);
    modalGoal().hide();
    toast("Goal deleted");
    loadMyYear(true);
  } catch (e) { toast(e.message, "error"); }
}

// Sheets for the page's "Download Excel" button.
function myYearSheets() {
  const d = _myYear;
  return [
    ["My Year", [["Year", d.year], ["Theme", d.theme], ["Why", d.why],
      ...d.checkins.map((c, i) => [`Q${i + 1} check-in`, c])]],
    ["Goals", [["Goal", "Kind", "Counts entries of", "Progress", "Target", "By", "Status", "Needed a month", "Not paid yet"],
      ...d.goals.map(g => [g.name, GOAL_TYPES[g.type].label, g.track || GOAL_TYPES[g.type].all || "", g.progress, g.target,
        MONTH_NAMES[g.due], goalStatusLabel(g), g.type === "limit" ? "" : g.perMonth, g.planned])]],
  ];
}
