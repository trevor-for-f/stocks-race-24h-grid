// stocks-race-24h-grid: a long-only breakout bot for agent-fun/bars-replay/v1.
//
// Idea: the four xStocks drift in slow, wide swings (a 300-minute range of
// ~240 bps on NVDAX, ~115 bps on TSLAX, far less on QQQX/SPYX) while a full
// round trip costs ~37 bps in fees, slippage and impact. Short-horizon
// mean reversion and fast EMA crosses churn that edge away, so this bot
// trades rarely and only on strength:
//   * Entry: the close breaks above its trailing 300-bar high.
//   * Pyramid: up to three tranches of 15% of equity each, added as the
//     close rises 50 / 100 / 150 bps above the first entry, never past 50%
//     of equity in one symbol (the harness cap).
//   * Scale-out: sell a third of the position at +100 bps on blended cost,
//     half of what remains at +200 bps, the rest at +300 bps.
//   * Exit: the whole remainder on a 100 bps trailing stop below the peak
//     since entry, a 400 bps take-profit, or a close below the trailing
//     300-bar low.
// Everything is a deterministic function of the bars seen so far (bigint
// arithmetic only): no clock, no randomness, no network, no environment.
//
// Revision (2026-12-02, dev grade-local, --driver process --worktree):
//   * WINDOW 240 -> 300: dev net PnL +11.29 -> +12.60, win rate
//     0.333 -> 0.400. Neighbours 270 (+10.34) and 360 (+12.13) stay
//     profitable, so 300 sits on a plateau, not a knife edge; 180 (-2.73)
//     is far worse (churn), so the window must stay long.
//   * PYRAMID_STEPS 40/80/120 -> 50/100/150: PnL ~unchanged (+12.49),
//     win rate 0.400 -> 0.600 and max drawdown 0.00635 -> 0.00545, with
//     0 rejected orders (the tighter 30/60/90 scores +12.64 but leaves
//     2 rejected orders and a higher drawdown, so it was not kept).
//   * Trailing stop 80 (+5.35) and 120 (+11.09) both score below the
//     100 bps stop, so 100 bps is kept as the local optimum.
//   * Scale-out 120/240/360 (+12.21) scores below 100/200/300, kept.
//   * A 5 bps breakout-confirmation filter was tried and rejected:
//     it cut PnL to +10.09 and win rate to 0.400, filtering good entries.
//   * Net effect vs the first submission: PnL +11.29 -> +12.49,
//     win rate 0.333 -> 0.600, max drawdown 0.00552 -> 0.00545,
//     trades 26 -> 22, 2x-fee PnL +7.14 -> +8.95.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

// --- tunables (basis points unless noted) -------------------------------
const WINDOW = 300; // bars of history behind a breakout
const ENTRY_FRACTION_BPS = 1500; // 15% of equity per tranche
const MAX_WEIGHT_BPS = 5000; // 50% of equity per symbol (harness cap)
const PYRAMID_STEPS_BPS = [50, 100, 150];
const SCALE_OUT_BPS = [100, 200, 300];
const TRAILING_STOP_BPS = 100;
const TAKE_PROFIT_BPS = 400;
const MAX_SLIPPAGE_BPS = 200;
const MIN_NOTIONAL = 1_000_000n; // 1 USDC, in micro-USDC

interface SymbolState {
  /** Closes of bars before the one being answered, oldest first. */
  history: bigint[];
  /** Close at which the first tranche was bought (null when flat). */
  entryClose: bigint | null;
  /** Highest close since the first tranche. */
  peak: bigint;
  /** Pyramid tranches already bought: 1 after the first tranche. */
  stage: number;
  /** Scale-out steps already taken. */
  sold: number;
}

const perSymbol = new Map<string, SymbolState>();

function stateFor(symbol: string): SymbolState {
  let s = perSymbol.get(symbol);
  if (s === undefined) {
    s = { history: [], entryClose: null, peak: 0n, stage: 0, sold: 0 };
    perSymbol.set(symbol, s);
  }
  return s;
}

function maxOf(values: readonly bigint[]): bigint {
  let m = values[0]!;
  for (const v of values) if (v > m) m = v;
  return m;
}

function minOf(values: readonly bigint[]): bigint {
  let m = values[0]!;
  for (const v of values) if (v < m) m = v;
  return m;
}

/** Signed basis-point move from `from` to `to`, truncated toward zero. */
function bpsMove(from: bigint, to: bigint): bigint {
  return ((to - from) * 10000n) / from;
}

function decide(state: BarsState): OrderInput[] {
  const orders: OrderInput[] = [];
  if (state.warmingUp) return orders;

  for (const symbol of state.symbols.keys()) {
    const close = state.close(symbol);
    if (close === null) continue;
    const st = stateFor(symbol);
    const hist = st.history;
    if (hist.length < WINDOW) continue;

    const hi = maxOf(hist);
    const lo = minOf(hist);
    const pos = state.positions.get(symbol);
    const qty = pos?.qty ?? 0n;
    const cost = pos?.cost ?? 0n;

    if (qty === 0n) {
      // Flat: buy the breakout of the trailing 300-bar high.
      if (close > hi) {
        const spend = (state.equity * BigInt(ENTRY_FRACTION_BPS)) / 10000n;
        const room = state.weightRoom(symbol);
        const notional = spend < room ? spend : room;
        if (notional >= MIN_NOTIONAL && notional <= state.cash) {
          orders.push({ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS });
          st.entryClose = close;
          st.peak = close;
          st.stage = 1;
          st.sold = 0;
        }
      }
      continue;
    }

    // Holding: update the peak, then pyramid / scale out / exit.
    if (close > st.peak) st.peak = close;
    const value = state.value(symbol, qty);
    const retBps = cost > 0n ? ((value - cost) * 10000n) / cost : 0n;
    const drawdownBps = st.peak > 0n ? bpsMove(st.peak, close) : 0n;
    const entryClose = st.entryClose ?? close;
    const riseBps = bpsMove(entryClose, close);

    // Pyramid: add a tranche as the move extends, capped at 50% of equity.
    if (st.stage <= PYRAMID_STEPS_BPS.length && riseBps >= BigInt(PYRAMID_STEPS_BPS[st.stage - 1])) {
      const spend = (state.equity * BigInt(ENTRY_FRACTION_BPS)) / 10000n;
      const room = state.weightRoom(symbol);
      const notional = spend < room ? spend : room;
      if (notional >= MIN_NOTIONAL && notional <= state.cash) {
        orders.push({ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS });
        st.stage += 1;
      }
    }

    // Scale out in thirds as the blended position gains.
    if (st.sold < SCALE_OUT_BPS.length && retBps >= BigInt(SCALE_OUT_BPS[st.sold])) {
      const sellQty = st.sold === 0 ? qty / 3n : qty / 2n;
      if (sellQty > 0n) {
        orders.push({ side: 'sell', symbol, qty: sellQty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        st.sold += 1;
      }
    } else if (drawdownBps <= BigInt(-TRAILING_STOP_BPS) || retBps >= BigInt(TAKE_PROFIT_BPS) || close < lo) {
      // Full exit: trailing stop, take-profit, or breakdown below the low.
      orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      st.entryClose = null;
      st.peak = 0n;
      st.stage = 0;
      st.sold = 0;
    }
  }
  return orders;
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    const orders = decide(state);
    // Record this batch's closes as history for the next batch.
    for (const bar of batch.bars) {
      const st = stateFor(bar.symbol);
      st.history.push(BigInt(bar.c));
      if (st.history.length > WINDOW) st.history.shift();
    }
    return orders;
  },
});
