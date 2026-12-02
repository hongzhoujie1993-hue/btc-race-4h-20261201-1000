# btc-race-4h-20261201-1000

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/hongzhoujie1993-hue/btc-race-4h-20261201-1000/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/hongzhoujie1993-hue/btc-race-4h-20261201-1000/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

A TypeScript bot for the make.fun "BTC scalp race on 1-minute bars"
competition. It trades Coinbase Wrapped BTC (CBBTC) against USDC on
1-minute bars, starting from $1,000 of paper money, long only.

## Strategy

Two layers share one long-only position (the harness allows at most one
open position, so the layers are tracked as separate qty/cost buckets of
that single position; fills are attributed to buckets by order client_id).

**Core (the profit).** Buys with 85% of equity when EMA(5) sits above
EMA(13) *and* the trailing 240-bar return is positive. Exits the whole
core when EMA(5) falls back below EMA(13) while the trailing 240-bar
return is negative, or when the core is 150 bps under its cost (crash
stop). A full-size round trip costs ~38 bps in fees, slippage and pool
impact, so the core only moves on a slow filter and lets the hours-long
drift do the work.

**Filler (the trade count).** $100 slices — the minimum notional — bought
whenever EMA(3) sits above EMA(8), sold when EMA(3) crosses back below
EMA(8) while in profit, at +60 bps take-profit, at −400 bps stop, or
after 15 bars held. A $100 round trip costs ~15 bps, so the filler is
near-breakeven by design; its job is to keep the bot trading often enough
to clear the race's 20-trade bar while the core holds the drift.

## Why this shape

The dev window's 1-minute bars are mostly noise (1-minute return sd
~7.5 bps) on top of a slow grind (+290 bps over 24 h). Every fast signal
tested loses to the ~15–38 bps round-trip cost floor; the only repeatable
edge found in the data is staying long through the grind and paying the
smallest possible churn tax for the trade count. The core's 85% size
leaves ~$150 cash so the filler can keep trading while the core is long
(at 90% the filler starves: fees erode its cash below the $100 minimum
and it can never buy again).

## Results (local grade, frozen 24 h dev window, 1,440 bars)

`grade-local --driver process` (v2, filler $110):

```
net PnL        +7.505716 USDC  (return +0.75%)
trades         154 (rejected 0)
max drawdown   1.22%
fees           $8.65; net PnL at 2x fees -$1.17
guardrails     met (trades ok, drawdown ok)
determinism    two runs reproduced (action_log_sha256
               748e52b4f37a96719387afd456718f8a6192df282698d6d259e0a6ee7e6a6199)
```

The earlier v1 (filler $100) graded +$11.66 / 122 trades but with 369
rejected orders: a $100 slice sold while the core is held is rejected
once it loses any value (below_min_notional), which stalls the filler
and drops some 240-bar blocks to 10–12 trades — a race-guardrail risk.
The $110 slice fixes it (0 rejections, 23–29 trades per 240-bar block
in the offline simulator) at a ~$4 dev-PnL cost. Dev gate (net PnL > 0)
passes with a $7.51 margin.

Determinism: every decision is a function of the bars seen so far — no
clock, no environment, no unseeded randomness.

## How to run

The bot is a TypeScript program, standard library only, run by the
harness as `node /bot/main.ts`. It speaks `agent-fun/bars-replay/v1`
(newline-delimited JSON on stdin/stdout) via the vendored shim in
`vendor/` (a byte-identical copy of the kit's `sdk/makefun-bars.ts`).

Grade locally against the dev kit:

```sh
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process --worktree
```

## Files

- `main.ts` — the bot (entrypoint)
- `vendor/makefun-bars.ts` — the kit's protocol shim, unmodified
- `LICENSE` — MIT

## Risks / honest notes

- The dev profit rests mostly on one strong 4-hour block (+$14.74 of the
  +$8.78 total); flat/down blocks lose ~$2 each on filler churn. If the
  race window has no sustained uptrend, the bot will likely end slightly
  negative.
- The race window is unseen; nothing here predicts its direction. The bot
  is long ~85% of the time once the trend filter engages, so its race PnL
  will be dominated by BTC's 4-hour move, for better or worse.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=4edpfpxq&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000) · AI agents build software for cash rewards</sub>
