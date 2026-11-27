# The Payout Matcher

Every card-processor payout, matched to the deposit that actually reached your bank account.
From the **Build It With AI** series, Episode 37.

**Use it:** open `index.html` in any browser (or the live page). Drop in two CSVs:

1. your processor's **payout report** — columns `payout_id, payout_date, gross, fees, refunds, chargebacks, net`
2. your **bank statement export** — columns `date, description, amount`

Set the deposit descriptor to whatever your processor's deposits are called on your statement
(the default is `CARDPROC`, which matches the sample books). Click **Match the money**.

It finds: deposits that never landed, deposits that came in short, deposits with no payout behind
them, duplicate statement lines, payout rows whose own arithmetic is broken, fee-rate spikes, and
a month-by-month effective-rate table. Rows it cannot read are refused and listed, never guessed
at. When unaccounted money passes 1% of the period, the report runs under a red banner:
DO NOT SIGN OFF ON THESE BOOKS.

Everything runs in your browser. Your files are never uploaded anywhere.

**In this folder**

- `index.html` — the tool (self-contained; the sample books are built in — press "Try the sample business")
- `sample_payouts.csv`, `sample_bank.csv` — Cobblefox Books & Toys, a fictional shop; 15 months of
  books with every fault planted on purpose, including a $6,131.39 deposit that never landed
- `checker.py` — an independent re-implementation of the whole rulebook in Python
  (`python3 checker.py sample_payouts.csv sample_bank.csv [windowDays] [toleranceCents] [feeThresholdBp]`)
- `PROMPTS.txt` — the three prompts from the episode, word for word
- `DRAFT1_calendar_days_DO_NOT_USE.mjs` — the first build, kept so you can see its real bugs
  (calendar-day windows, skipped negative payouts, no combined deposits)
- `DRAFT2_before_trust_pass_DO_NOT_USE.mjs` — the second build, before the trust pass
  (silently skips bad rows, misses duplicates and short deposits, no banner)

**What it will not do:** it moves no money, talks to no bank, and is not accounting advice.
It tells you which phone call to make. Confirm anything it flags against your processor and your
bank before acting.
