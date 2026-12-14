# Year Planner

A personal expense tracker you can use on your phone. Your data lives in a Google Sheet in your own Google Drive; this small Node.js app reads and writes it.

**Screens:** Add (quick expense entry) · Month (budget vs actual, plus a year table) · Invest · Cash (bank balances and transfers).

**Multi-year:** use the ‹ › arrows on the Month screen to move between months and years. When a new year has no budget, the app offers a button to copy last year's budget into it. Edit the amounts afterwards in the Google Sheet.

## How it fits together

```
Phone (browser / home-screen app) ──► Node.js app on Render ──► Google Sheet in your Drive
```

- Sign-in: "Sign in with Google", allowed only for the email in `ALLOWED_EMAIL`.
- The app reaches the sheet through a Google **service account** (a robot Google account). You share the sheet with it, the same way you'd share with a person.
- The sheet's tabs and columns: `Actuals`, `Budget`, `Attributes`, `Investments`, `InvestTracker`, `CashFlow`. If a tab is missing, the app creates it with the right headers when it starts.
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
