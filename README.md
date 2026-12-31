# Finance Dashboard (web version)

A personal finance tracker you can use on your phone or computer. It is the web version of the earlier Python/Excel dashboard. Your data lives in a Google Sheet in your own Google Drive, and this Node.js app reads and writes it.

**Full dashboard (`/`)** has the same sections and features as the Python version:
- **Dashboard:** KPI cards, actual vs budget bars, spend donut, and a savings trend, with MoM, QoQ and YoY views
- **Actuals** and **Budget:** filters, add, edit, delete, bulk delete, sorting, Excel upload/template and batch entry
- **Planning:** recurring entries across a month range
- **My Year:** your theme for the year, up to five goals with progress, and a short check-in each quarter
- **Reconciliation:** money position, category cards, credit-card spend, variance table and a detail view
- **Investment Forecast:** 10/20/30-year horizons, maturity view and a growth chart. Inputs save to the sheet automatically
- **Investment Tracker:** portfolio by type and by instrument, optional linked Actuals entry, and sync to forecast
- **Cash Flow:** bank balances, projected balances and transfers

The sidebar groups these pages into sections you can open and close: **My Yearly Goal** (My Year), **Tracker**, **Investment** and **Loan**. **Budget** and **Cash Flow** are hidden from the menu for now. Their pages and data are still there; to bring one back, remove `hidden` from its button in `views/dashboard.html`.

On a phone, the sidebar becomes a ☰ menu.

**Quick Add (`/quick`)** is a simple phone screen for adding an expense in a few taps, plus a monthly budget vs actual view.

**Multi-year:** every screen has a year filter. To start a new year's budget, use the button on Quick Add's month view (or **Budget → Copy Year** when Budget is shown in the menu). It copies one year's budget lines into another year.

## How it fits together

```
Phone or PC browser ──► Node.js app on Render ──► Google Sheet in your Drive
```

- Sign-in: "Sign in with Google", allowed only for the email in `ALLOWED_EMAIL`.
- The app reaches the sheet through a Google **service account** (a robot Google account). You share the sheet with it, the same way you'd share with a person.
- The sheet's tabs and columns: `Actuals`, `Budget`, `Attributes`, `Investments`, `InvestTracker`, `CashFlow`, `MyYear`, `Goals`. If a tab is missing, the app creates it with the right headers when it starts.
- To add a transaction type, bank, status or investment type, type it into the `Attributes` tab. The app picks it up within about 15 seconds.

## One-time setup (about 20 minutes)

### 1. Google Cloud: let the app open your sheet

1. Go to <https://console.cloud.google.com/> and sign in with your Google account. Create a new project (e.g. "year-planner").
2. Search for **Google Sheets API** in the top search bar, open it, and click **Enable**.
3. Search for **Service accounts** → **Create service account**. Give it a name like `planner`, then click **Done**. Skip the optional steps.
4. Click the new service account → **Keys** tab → **Add key** → **Create new key** → **JSON**. A `.json` file downloads. Keep it private.
5. Copy the service account's email (it looks like `planner@your-project.iam.gserviceaccount.com`).
6. Open your Google Sheet → **Share** → paste that email → set it to **Editor** → **Send**.

### 2. Google Cloud: "Sign in with Google"

1. In the same project, search for **Google Auth Platform** (it may be named **OAuth consent screen**). Click **Get started**, enter an app name ("Year Planner") and your email. Choose **External** as the audience.
2. Under **Audience** → **Test users**, add your own Gmail address.
3. Go to **Clients** → **Create client** → type **Web application**.
4. Under **Authorized JavaScript origins**, add `http://localhost:3000`. You'll add your Render address after step 3.
5. Click **Create** and copy the **Client ID** (it ends with `.apps.googleusercontent.com`).

### 3. Render: put the app online (free)

1. Sign up at <https://render.com> with your GitHub account.
2. **New** → **Web Service** → pick this repository. Choose the following:
   - Runtime: **Node**, Build command: `npm install`, Start command: `npm start`, Instance type: **Free**
3. Under **Environment variables**, add these:

| Name | Value |
|---|---|
| `SHEET_ID` | The long code in your sheet's web address, between `/d/` and `/edit` |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Open the downloaded `.json` key file in Notepad, copy **everything**, and paste it here |
| `GOOGLE_CLIENT_ID` | The Client ID from step 2 |
| `ALLOWED_EMAIL` | Your Gmail address |
| `SESSION_SECRET` | Any long random text, e.g. mash the keyboard for 40 characters |

4. Click **Deploy**. When it's live, Render shows your address, e.g. `https://year-planner-xxxx.onrender.com`.
5. Go back to Google Cloud → **Clients** → your client → add that address under **Authorized JavaScript origins** → **Save**. It can take a few minutes to take effect.

Note: on Render's free plan, the app goes to sleep after 15 minutes without use. The first open after that takes about a minute.

### 4. Put it on your phone

Open your Render address on the phone and sign in.
- **iPhone (Safari):** Share button → **Add to Home Screen**.
- **Android (Chrome):** ⋮ menu → **Add to Home screen** / **Install app**.

It now opens like a normal app.

## Updating the app

Any change pushed to the `main` branch on GitHub redeploys on Render automatically.

## Running it on a computer (optional)

```
npm install
cp .env.example .env   # fill in the values
node --env-file=.env server.js
```
Then open <http://localhost:3000>.

## How the numbers are worked out

- **Budget vs actual:** for each month, totals per transaction type. `Cancelled` entries are ignored.
- **Bank balance:** cash-flow entries (opening balances, transfers, adjustments) plus `Fully Paid` actuals for that bank (income adds, spending subtracts).
- **Investment projection:** opening balance plus monthly contribution, growing at the annual return % over the duration set in the `Investments` tab.

## Ongoing loans

The **Ongoing Loans** page (Loan section) tracks bank loans. Add a loan once and the app builds its EMI schedule.

- Tick EMIs as you pay them. **Mark past EMIs paid** ticks everything due before today, using the due dates.
- **What if…** shows the effect of a part payment, a higher EMI or a new interest rate. **Apply** updates the schedule and adds a line to the loan's history.
- Once an EMI is paid or a change applied, the loan's original terms can't be edited; use What if instead.
- Ticking an EMI here does not add it to Actuals, and the other way round.
- The app creates two sheet tabs for this: `Loans` (one row per loan) and `LoanSchedule` (one row per EMI). A loan typed straight into `Loans` gets its schedule when you next open the page.

## Savings loan (borrowing from your own savings)

When spending runs over income and you dip into savings, the app treats it as a loan to yourself.
On start-up it adds these types to the Attributes tab (category **Savings Loan**):

- **Savings Opening Balance**: add once (e.g. dated 1 Jan) with what's in your savings fund.
- **Savings Opening Owed**: optional, if you already owe the fund something.
- **Borrow from Savings**: when you take money out.
- **Repay Savings**: when you put it back.

These are not counted as income or expense, so budget vs actual stays honest. The dashboard's
**Savings Loan** page shows opening fund, borrowed, repaid, what you owe and the fund balance,
month by month. Each year starts from the previous year's closing figures automatically.
In **Reconciliation**, borrow and repay entries are listed as their own rows with a separate subtotal.

## My Year (theme and goals)

Each year has its own theme, up to five goals, and a note per quarter. The Dashboard shows one line
with the theme and how many goals are on track; tap it to open the page.

| Kind of goal | What counts as progress |
|---|---|
| Invest | Paid Actuals in the Investment category (all, or one type) |
| Pay down a loan | Paid Actuals in the Loan category (all, or one type). EMIs include interest |
| Pay back my savings | Paid **Repay Savings** entries |
| Keep spending under a limit | Paid Actuals in the Expense category (all, or one type) |
| Something else | The amount you type in yourself |

Entries marked **Yet to be Paid** are shown as planned and don't count until you mark them paid.
A goal is **behind** when less than an even monthly share has been done by the end of last month.
