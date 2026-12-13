# Stage 3c — Forecast and loan payoff planner — design

Base: branch `feat/stage3c-forecast` from `main` (9a8a7d3, Stages 2a/3a/3b merged). Parent spec
`docs/superpowers/specs/2026-12-09-budget-app-design.md` §6 Stage 3: "Forecasting (3/6/12 months),
loan payoff simulator". Reports domain: `src/domain/reports.ts`.

User context: new to budgeting, Android, IQD with some USD, prepaid cards and cash, personal
"I owe" debts (liability accounts) and "Lent to X" categories. Asked repeatedly for ease of use.
There are no scheduled/recurring transactions yet (later stage), so the forecast is built from
history and targets, and says so.

## A. Forecast card (Reports tab, after Net worth)

Question it answers: "Where will my money be in 3 / 6 / 12 months if I keep going like this?"

- Horizon chips: 3 months · 6 months · 12 months (default 6; setting key `reports.forecastHorizon`).
- **Monthly pace** from the last 3 complete months (fewer if the budget is younger; at least 1
  complete month needed, else the card says "Forecast needs one full month of history."):
  - Income per month = average of `incomeVsSpending` income for those months.
  - Spending per month = the larger of (average spending for those months) and (Σ monthly need of
    all category targets, via the existing targets domain — monthly/weekly converted to a month,
    by_date spread over its months left, refill/spending_limit counted at their amount). Shown as
    which one was used: "based on your last 3 months" or "based on your targets".
  - Debt payments per month = average of the last 3 months' payments to "I owe" accounts (already
    counted as spending — not added twice; used only for the debt line).
- **Projection**: month-end wallets for each future month = today's wallets (current
  `moneyPicture` wallets) + n × (income − spending). Debt projection: each "I owe" balance reduced
  by its own average monthly payment, never below 0. Net worth line = wallets + people owe you
  (held flat) − projected debt.
- Shown: a bar row of projected wallets per month (red bars when below 0), the end value with
  label "In 6 months: IQD …", the pace lines (Income / Spending / "+ … a month" or "− … a month"),
  and when projected wallets go below 0: "At this pace your wallets run out in <Month YYYY>."
  When the pace is positive and there are debts: "Debts paid off by <Month YYYY>" (the latest
  payoff among debts with a positive pace), or "Some debts have no payments yet."
- Tap the card → nothing new; the explanation line under it: "A simple projection from your
  recent months. It doesn't know about one-off costs yet."
- Integers only, IQD, U+2212 minus, rounding half away from zero for averages.

## B. Loan payoff planner

Opened from: the register screen of an "I owe" account (a "Payoff plan" button in the header,
only for liability accounts), and from the "You owe" line of the Where's my money sheet when
there is exactly one debt (more than one → a small chooser listing debts).

A sheet titled "Pay off <name>":
- Current balance owed (in the account's currency; IQD equivalent under it for USD).
- **Monthly payment** keypad field (the app's keypad, starts at the average monthly payment of the
  last 3 months, or empty with Save-like controls disabled until typed).
- Optional **interest** "% a year" (default 0; most personal debts have none) — a small numeric
  field with 0–100, one decimal.
- Results update as you type:
  - "Paid off in N months — <Month YYYY>".
  - "Total paid: …" and, when interest > 0, "Interest: …".
  - If the payment doesn't cover the monthly interest: "This payment doesn't cover the interest —
    the debt would grow." (no month count).
  - Comparison row: "+25%" payment → months and date, so the user sees the effect of paying more.
- **Make it a plan** button: sets (or updates) a monthly target equal to the payment on the
  category used for this debt's payments — the most recent category of a transfer/payment to this
  account; if none, a picker (two-level CategoryPicker) to choose one. Confirmation toast
  "Plan saved: IQD … every month for <name>". This is the only write the planner does.
- Math: monthly compounding at rate/12 on the remaining balance, payment applied after interest;
  last payment is the remainder; integer minor units, rounding half away from zero each month;
  cap at 600 months ("More than 50 years").

## Out of scope

Scheduled/recurring transactions and bill calendar (next stage after dark mode), scenario editing
of income, savings goals planner, lent-money collection planner.

## Rulings made without asking

- Forecast uses max(history, targets) for spending — cost: may look pessimistic if targets are
  generous; label says which was used.
- Debt projection assumes the recent payment pace continues — cost: lumpy payments project oddly.
- The planner's only write is a monthly target — cost: the user still records actual payments.
- Default forecast horizon 6 months.
