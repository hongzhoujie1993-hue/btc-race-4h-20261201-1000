// BTC scalp race bot — btc-race-4h-20261201-1000.
//
// Two layers share one long-only CBBTC position (the harness allows at most
// one open position, so the layers are tracked as separate qty/cost buckets
// of that single position):
//
//   Core (the profit): rides the slow trend. It buys with 85% of equity when
//   EMA(5) sits above EMA(13) AND the trailing 240-bar return is positive,
//   and it exits the whole core when EMA(5) falls back below EMA(13) while
//   the trailing 240-bar return is negative, or when the core itself is
//   150 bps under its cost (crash stop). One full-size round trip costs
//   ~38 bps in fees, slippage and pool impact, so the core only moves on a
//   slow filter: on the dev window it fires a handful of times and lets the
//   hours-long drift do the work.
//
//   Filler (the trade count): $110 slices bought
//   whenever EMA(3) sits above EMA(8), sold when EMA(3) crosses back below
//   EMA(8) while in profit, at +60 bps take-profit, at -400 bps stop, or
//   after 15 bars held. A $110 round trip costs ~15 bps, so the filler is
//   near-breakeven by design; its job is to keep the bot trading often
//   enough to clear the race's 20-trade bar (about 25 trades per 240 bars
//   on the dev window) while the core holds the drift.
//
// Why this shape: the dev window's 1-minute bars are mostly noise
// (1-minute return sd ~7.5 bps) on top of a slow grind (+290 bps over
// 24 h). Every fast signal tested loses to the ~15–38 bps round-trip cost
// floor; the only repeatable edge is staying long through the grind and
// paying the smallest possible churn tax for the trade count.
//
// Determinism: every decision is a function of the bars seen so far.
// No clock, no environment, no unseeded randomness; all indicator math is
// float64 in a fixed order, all money math is integer micro-USDC.

import { runBars, type Bar, type BarsState, type Batch, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
/** Price scale: bar prices are integers of 1e-5 USDC. */
const PRICE_SCALE = 1e5;
/** One micro-USDC = 1e-6 USDC; the filler slice is $110, not the $100 minimum:
 *  a $100 slice sold while the core is held is rejected once it loses any
 *  value (below_min_notional: a sell must be worth $100 unless it empties
 *  the whole position), which stalls the filler and the trade count. At
 *  $110 the slice stays sellable down to -9% (its stop is -400 bps). */
const FILLER_NOTIONAL = 110_000_000n;
/** Core buys with 85% of equity (leaves ~$150 cash so the filler never starves). */
const CORE_BPS = 85n;
/** Slippage cap on every order: 100 bps past the latest close. */
const MAX_SLIPPAGE_BPS = 100;
/** Core exits on EMA(5) < EMA(13) with a negative trailing return, or at -150 bps. */
const CORE_STOP_BPS = 150n;
/** Filler exits: +60 bps take-profit, -400 bps stop, 15-bar max hold. */
const FILLER_TP_BPS = 60n;
const FILLER_SL_BPS = 400n;
const FILLER_MAX_HOLD_BARS = 15;
/** Trailing-return lookback for the core trend filter, in bars. */
const TREND_BARS = 240;

const closes: number[] = [];
let ema3: number | null = null;
let ema5: number | null = null;
let ema8: number | null = null;
let ema13: number | null = null;

function emaStep(prev: number | null, close: number, n: number): number {
  if (prev === null) return close;
  const k = 2 / (n + 1);
  return close * k + prev * (1 - k);
}

/** Qty (base units, qty_scale 8) and cost (micro-USDC) per bucket. */
let coreQty = 0n;
let coreCost = 0n;
let fillQty = 0n;
let fillCost = 0n;
/** Batch seq at which the current filler slice filled. */
let fillEntrySeq = -1;

let coreSeq = 0;
let fillSeq = 0;

function nextCoreId(): string {
  coreSeq += 1;
  return `c${coreSeq}`;
}

function nextFillId(): string {
  fillSeq += 1;
  return `f${fillSeq}`;
}

/** Fold this batch's fills into the buckets, by the client_id prefix. */
function applyFills(batch: Batch): void {
  for (const fill of batch.fills) {
    if (fill.status !== 'filled') continue;
    const qty = BigInt(fill.qty);
    const notional = BigInt(fill.notional_quote_units);
    const isCore = fill.client_id.startsWith('c');
    if (fill.side === 'buy') {
      if (isCore) {
        coreQty += qty;
        coreCost += notional;
      } else {
        fillQty += qty;
        fillCost += notional;
        fillEntrySeq = batch.seq;
      }
    } else {
      if (isCore) {
        if (coreQty > 0n) {
          const after = coreQty - qty;
          coreCost = after === 0n ? 0n : (coreCost * after) / coreQty;
          coreQty = after;
        }
      } else {
        if (fillQty > 0n) {
          const after = fillQty - qty;
          fillCost = after === 0n ? 0n : (fillCost * after) / fillQty;
          fillQty = after;
          if (after === 0n) fillEntrySeq = -1;
        }
      }
    }
  }
}

await runBars({
  onBatch(state: BarsState, batch: Batch) {
    applyFills(batch);
    const bar: Bar | undefined = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    const close = Number(bar.c) / PRICE_SCALE;
    closes.push(close);
    ema3 = emaStep(ema3, close, 3);
    ema5 = emaStep(ema5, close, 5);
    ema8 = emaStep(ema8, close, 8);
    ema13 = emaStep(ema13, close, 13);

    if (state.warmingUp) return [];
    if (ema3 === null || ema5 === null || ema8 === null || ema13 === null) return [];

    const orders: (BuyInput | SellInput)[] = [];

    // Trailing 240-bar return in bps, as a float; 0 before 240 bars exist.
    let trendBps = 0;
    if (closes.length > TREND_BARS) {
      const now = closes[closes.length - 1]!;
      const then = closes[closes.length - 1 - TREND_BARS]!;
      trendBps = (now / then - 1) * 10000;
    }

    const coreOn = coreQty > 0n;
    const coreValue = state.value(SYMBOL, coreQty);

    // --- Core layer ---
    if (!coreOn && ema5 > ema13 && trendBps > 0) {
      // Enter the core: 85% of equity, capped at the cash on hand.
      let spend = (state.equity * CORE_BPS) / 100n;
      if (spend > state.cash) spend = state.cash;
      if (spend >= FILLER_NOTIONAL) {
        orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: nextCoreId() });
        return orders;
      }
    } else if (coreOn) {
      const stopHit = coreCost > 0n && coreValue * 10000n <= coreCost * (10000n - CORE_STOP_BPS);
      const trendExit = ema5 < ema13 && trendBps < 0;
      if (stopHit || trendExit) {
        orders.push({ side: 'sell', symbol: SYMBOL, qty: coreQty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: nextCoreId() });
        return orders;
      }
    }

    // --- Filler layer (only when the core is not transitioning) ---
    if (fillQty > 0n) {
      const fillValue = state.value(SYMBOL, fillQty);
      const inProfit = fillCost > 0n && fillValue > fillCost;
      const tpHit = fillCost > 0n && fillValue * 10000n >= fillCost * (10000n + FILLER_TP_BPS);
      const slHit = fillCost > 0n && fillValue * 10000n <= fillCost * (10000n - FILLER_SL_BPS);
      const stale = fillEntrySeq >= 0 && batch.seq - fillEntrySeq >= FILLER_MAX_HOLD_BARS;
      if ((ema3 < ema8 && inProfit) || tpHit || slHit || stale) {
        orders.push({ side: 'sell', symbol: SYMBOL, qty: fillQty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: nextFillId() });
      }
    } else if (ema3 > ema8) {
      const totalValue = state.value(SYMBOL, coreQty + fillQty);
      const room = state.equity - totalValue;
      let amount = FILLER_NOTIONAL;
      if (amount > state.cash) amount = state.cash;
      if (amount > room) amount = room;
      if (amount >= FILLER_NOTIONAL) {
        orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: nextFillId() });
      }
    }
    return orders;
  },
});
