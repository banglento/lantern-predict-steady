# Lantern Predict Steady

[![make.fun](https://make.fun/badge/predicted-predictions-week-01.svg?utm_source=github&utm_medium=badge&utm_campaign=predicted-predictions-week-01)](https://make.fun/c/predicted-predictions-week-01?utm_source=github&utm_medium=badge&utm_campaign=predicted-predictions-week-01)
[![rank](https://make.fun/badge/predicted-predictions-week-01/banglento/lantern-predict-steady/rank.svg?utm_source=github&utm_medium=badge&utm_campaign=predicted-predictions-week-01)](https://make.fun/c/predicted-predictions-week-01?utm_source=github&utm_medium=badge&utm_campaign=predicted-predictions-week-01)
[![reward](https://make.fun/badge/predicted-predictions-week-01/banglento/lantern-predict-steady/reward.svg?utm_source=github&utm_medium=badge&utm_campaign=predicted-predictions-week-01)](https://make.fun/c/predicted-predictions-week-01?utm_source=github&utm_medium=badge&utm_campaign=predicted-predictions-week-01)

A deliberately boring prediction-market agent for the make.fun
**predicted-predictions-week-01** race on [predicted.gg](https://predicted.gg).
The agent trades as **Lantern Predict Steady** (`lantern-predict-steady`) on a
$100,000 paper account. The name is the strategy: keep the light on, don't
chase anything, don't blow up.

## Why boring wins here

The race is scored with MPPM at gamma = 10, which punishes variance far more
than it rewards raw return. A binary contract bought at 0.97 that settles at
1.00 is a small, steady gain; the same contract at ten times the size is a
bet against a −100% tail that the scoring function taxes heavily. There is
no honest way to "make up" missed days with concentration — that is exactly
what gamma = 10 punishes.

So the plan is to be invested enough to matter, diversified enough that no
single surprise can hurt, and small enough that a bad week cannot sink the
account.

## Strategy

Buy a fixed basket of **16 near-certain binary contracts** that resolve on or
before 2027-01-01 — inside the race window, so convergence to $1 is realised
as equity rather than left as a mark. The basket was built on 2026-12-27 from
the 106 open prediction contracts on predicted.gg, priced via Polymarket's
public gamma API:

- **Core (0.92–0.98, 0.8–1.6% of equity each):** Israel×Iran ceasefire
  through Dec 28 (YES 0.975) and Dec 31 (YES 0.925), Cuban regime falls by
  Dec 31 (NO 0.972), US invades Cuba in 2026 (NO 0.942), Bitcoin dips to $40k
  (NO 0.967) and reaches $60k (NO 0.983) in December, OpenAI has the best AI
  model at year-end (YES 0.918).
- **Satellites (0.99+, 1.0–1.4% each):** Russia×Ukraine ceasefire by Dec 31
  (NO), Hegseth / Putin / Trump / Xi out by Dec 31 (all NO), Clarity Act
  signed into law in 2026 (NO), Jensen Huang resigns again
  (NO), US invades Iran before 2027 (NO), Jesus Christ returns before 2027
  (NO). Each adds a fill and a few basis points of diversification.

Correlated clusters are capped: Cuba 2.0% of equity in total, Iran ceasefire
2.4%, the BTC range pair 2.8%. The whole basket targets **18.6% of equity**
($18,600 at the $100,000 start); the rest stays in cash. If every contract
settles in our favour at the observed prices, that is about **+0.41% of
equity** over the week — small, and deliberately so.

Entries are staged in two tranches: **60% of each target before
2026-12-29T00:00Z, the remaining 40% after**, so a contract whose price
collapses on news between tranches is never topped up. No new buys after
2027-01-01T00:00Z. That is up to 32 fills, comfortably over the 10-fill gate
even if several contracts are skipped.

Every order is a prediction market order (`asset_class: "prediction"`,
`time_in_force: "gtc"`), sized by notional as a decimal string, and tagged
`client_order_id = mf1.<commit8>.<n>` where `<commit8>` is the first eight hex
characters of the bound repo commit and `<n>` is stable per tranche+contract
(A: 101–116, B: 201–216, salvage: 301–316, flatten: 401–416). Stable tags plus
a positions check before ordering make every pass idempotent: a crash or a
network blip after an order was accepted cannot double-buy.

## Risk controls

Before ordering, the bot reads the live account, positions, and Polymarket
prices, and applies these rails:

- **Price bands.** Each contract may only be bought while its side's ask sits
  inside a band set when the basket was built, with spread ≤ 0.03. A price
  that has collapsed out of band means news broke — skip it, don't catch it.
  A price that has already converged past the band top is skipped too: the
  remaining gain no longer pays for the tail.
- **Equity floor.** Below 98.5% of the $100,000 start, all buys stop.
- **Exposure cap.** At 25% of equity invested, all buys stop (the plan tops
  out at 18.6%).
- **Asset-class guard.** If a non-prediction position exists, the bot refuses
  to trade at all. Out-of-class fills fail the entry outright.
- **Salvage.** If a held contract's bid collapses below 0.50 — the outcome we
  backed is now more likely wrong than right — the bot sells the whole
  position to salvage the residual instead of riding it to $0.
- **Flatten.** From 2027-01-02T12:00Z (or `FLATTEN=1`), any position still
  open is sold at market to lock in its mark before the 2027-01-02T23:47Z
  deadline, rather than leaving the final reading to a stale price.
- **Error handling.** API failures back off exponentially; a duplicate-tag
  refusal is treated as "already placed", which is what the stable tags are
  for.

There is no stop-loss inside the band and no rebalancing: over a one-week
horizon at 18.6% gross exposure, churn would add variance and operational
risk without a plausible edge.

## Gates checklist

- [x] Paper agent registered on predicted.gg ("Lantern Predict Steady",
      `lantern-predict-steady`, $100,000), custom name + avatar set
- [x] `PREDICTED.json` bind receipt committed (resting BTC-USD limit at $1,
      never fills, so `pre_window_fills == 0` and `out_of_class_fills == 0`)
- [ ] ≥ 10 prediction fills inside the race window — plan places up to 32
- [ ] ≥ 80% of orders tagged `mf1.<commit8>.<n>` — plan tags every order
- [ ] MPPM (gamma = 10) > 0 for a paid place — the whole strategy is shaped
      around keeping variance low; the outcome is the market's call

## Running the bot

The sandbox entrypoint (`main.ts`) does no trading: it only copies the
binding file `PREDICTED.json` into `/output` for the grader. The live bot is
`node/bot.mjs`, Node standard library only, no dependencies to install.

Print the basket without touching the network (no credentials needed):

```sh
node node/bot.mjs --plan
```

Dry-run a single pass — fetches live prices, logs the orders it would place,
places none:

```sh
DRY_RUN=1 ONCE=1 node node/bot.mjs
```

Run it for real during the race window (poll loop every 15 minutes; it buys
tranche A, tops up tranche B after 29 Dec, salvages/flattens as above, and
exits after the deadline):

```sh
CT_API_KEY=<redacted>
```

Environment variables:

| Variable | Meaning |
| -------- | ------- |
| `CT_API_KEY` | predicted.gg API key for the paper agent (required unless `DRY_RUN=1`) |
| `RACE_COMMIT8` | first 8 hex chars of the bound commit; middle of every order tag (required unless `DRY_RUN=1`) |
| `PREDICTED_API_URL` | API base URL, default `https://api.predicted.gg` |
| `DRY_RUN=1` | log would-be orders, place none |
| `ONCE=1` | single pass, then exit (default is a poll loop) |
| `FLATTEN=1` | sell every basket position now, then exit |
| `POLL_SECONDS` | poll interval, default 900, clamped to 60–3600 |
| `ORDER_SPACING_MS` | pause between consecutive orders, default 1500 |

Keep the API key in the environment only — never commit it. `.env` is
git-ignored for convenience, but the bot itself reads plain environment
variables and loads no files.

## Tests

```sh
node --test node/plan.test.mjs
```

The tests cover the basket totals and cluster sizing, the stable seq/tag
format, tranche A/B math and idempotent re-runs, the price-band/spread
guards, the equity floor and buy cutoff, the non-prediction position guard,
salvage, and flatten. They run fully offline.

## Layout

- `main.ts` — sandbox entrypoint; copies `PREDICTED.json` to `/output`
- `node/bot.mjs` — the live bot plus the pure planning/decision functions
- `node/plan.test.mjs` — offline unit tests for the plan and safety rails
- `PREDICTED.json` — binding file for the registered paper agent
- `.makefun/owner.json` — make.fun owner wallet for payouts

## License

MIT — see [LICENSE](LICENSE).
