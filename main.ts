// Tidegate Dec22: a deterministic hourly trading bot for agent-fun/bars-replay/v1.
//
// The scored final window is 72 future hourly bars that do not exist when
// entries close, so the design goal is robustness across market directions,
// not a fit to the dev window. Parameters were chosen on rolling 72-bar
// windows of the kit dev data plus a return-mirrored copy of it (so a
// down-trending dev set cannot teach the bot to simply hide in cash):
//
// - Open 35% invested, equal weight across every priced symbol, keeping 65%
//   dry powder. Equal weight is the buy-and-hold baseline's shape; starting
//   lighter means a falling first day hurts less than it hurts the baseline,
//   and the opening seven buys already clear most of the 8-trade guardrail.
// - Let that basket run for 24 bars. From bar 24, rebalance every 12 bars
//   toward the top 6 symbols by volatility-normalised log momentum
//   (12-bar return weighted 2, 24- and 48-bar weighted 1, each divided by
//   hourly volatility times sqrt(lookback)). Only positive scores are held;
//   frequent rebalancing was tested and churned fees without an edge.
// - Gross exposure follows breadth: 0% when no symbol scores positive,
//   rising with sqrt(breadth) to 95% when all do. In a broad rally the bot
//   is nearly fully invested like the baseline; in a broad slide it mostly
//   sits out, which is where it can beat buy-and-hold.
// - A 4%-of-equity no-trade band keeps turnover (10 bps fee + 5 bps
//   slippage + pool impact per fill) from eating the edge. The band is
//   dropped at the bar-48 rebalance if fewer than 12 orders have been sent,
//   so the entry comfortably clears the 8-trade guardrail in a quiet window.
// - A 10% drawdown brake halves target exposure while equity sits well
//   below its peak, protecting the 25% maximum-drawdown guardrail.
// - Rebalances are two-step: sells go out on the rebalance bar, the buys
//   they fund on the next bar, because a sell's proceeds never fund a buy
//   in the same reply. No rebalance starts in the last 6 bars.
//
// Orders decided on bar k fill at bar k+1's open, so every decision uses
// only closes already seen (warm-up bars included, for history). No clock,
// no environment, no randomness: two executions produce identical logs.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const INITIAL_GROSS = 0.35;
const FIRST_REBALANCE = 24;
const REBALANCE_EVERY = 12;
const LOOKBACKS: ReadonlyArray<readonly [number, number]> = [[12, 2], [24, 1], [48, 1]];
const TOP_K = 6;
const GROSS_MIN = 0.0;
const GROSS_MAX = 0.95;
const BAND = 0.04;
const MAX_WEIGHT = 0.25;
const MAX_SLIPPAGE_BPS = 1000;
const MIN_ORDER_FRACTION = 0.002; // of equity; smaller trades are not worth fees
const GUARDRAIL_CHECK_BAR = 48;
const GUARDRAIL_MIN_ORDERS = 12;
const DRAWDOWN_BRAKE = 0.10;
const STOP_BEFORE_END = 6;

const history = new Map<string, number[]>(); // symbol -> closes in arrival order
let started = false;
let deferredTarget: Map<string, number> | null = null;
let ordersSent = 0;
let peakEquity = 0n;

function recordCloses(state: BarsState, fresh: ReadonlySet<string>): string[] {
  const priced: string[] = [];
  for (const info of state.hello.symbols) {
    const raw = state.close(info.symbol);
    if (raw === null) continue;
    priced.push(info.symbol);
    if (fresh.has(info.symbol)) {
      const closes = history.get(info.symbol) ?? [];
      closes.push(Number(raw) / 10 ** info.price_scale);
      history.set(info.symbol, closes);
    }
  }
  return priced;
}

function momentumScore(symbol: string): number | null {
  const closes = history.get(symbol) ?? [];
  let total = 0;
  let weightSum = 0;
  for (const [lookback, weight] of LOOKBACKS) {
    if (closes.length <= lookback) continue;
    const ret = Math.log(closes[closes.length - 1] / closes[closes.length - 1 - lookback]);
    const hourly: number[] = [];
    for (let j = closes.length - lookback; j < closes.length; j++) {
      hourly.push(Math.log(closes[j] / closes[j - 1]));
    }
    let vol = 0.01;
    if (hourly.length > 2) {
      const mean = hourly.reduce((a, b) => a + b, 0) / hourly.length;
      vol = Math.sqrt(hourly.reduce((a, b) => a + (b - mean) ** 2, 0) / hourly.length);
    }
    vol = Math.max(vol, 0.002);
    total += (weight * ret) / (vol * Math.sqrt(lookback));
    weightSum += weight;
  }
  return weightSum === 0 ? null : total / weightSum;
}

function targetWeights(priced: string[]): Map<string, number> | null {
  const scores = new Map<string, number>();
  for (const symbol of priced) {
    const value = momentumScore(symbol);
    if (value !== null) scores.set(symbol, value);
  }
  if (scores.size === 0) return null;
  const breadth = [...scores.values()].filter((v) => v > 0).length / scores.size;
  const gross = GROSS_MIN + (GROSS_MAX - GROSS_MIN) * Math.sqrt(breadth);
  const ranked = [...scores.keys()].sort((a, b) => {
    const d = scores.get(b)! - scores.get(a)!;
    return d !== 0 ? d : a < b ? -1 : 1;
  });
  const candidates = ranked.slice(0, TOP_K).filter((s) => scores.get(s)! > 0);
  if (candidates.length === 0) return new Map();
  const each = Math.min(MAX_WEIGHT, gross / candidates.length);
  return new Map(candidates.map((s) => [s, each]));
}

function currentWeights(state: BarsState): Map<string, number> {
  const equity = Number(state.equity);
  const out = new Map<string, number>();
  if (equity <= 0) return out;
  for (const [symbol, holding] of state.positions) {
    out.set(symbol, Number(state.value(symbol, holding.qty)) / equity);
  }
  return out;
}

function minOrderUnits(state: BarsState): bigint {
  const byFraction = BigInt(Math.floor(MIN_ORDER_FRACTION * Number(state.equity)));
  const floor = BigInt(state.hello.fees.min_notional_quote_units);
  return byFraction > floor ? byFraction : floor;
}

function buyOrders(state: BarsState, target: Map<string, number>, current: Map<string, number>, band: number): OrderInput[] {
  const equity = Number(state.equity);
  let wanted: Array<[string, bigint]> = [];
  for (const symbol of [...target.keys()].sort()) {
    const diff = target.get(symbol)! - (current.get(symbol) ?? 0);
    if (diff > band) wanted.push([symbol, BigInt(Math.floor(diff * equity))]);
  }
  const total = wanted.reduce((a, [, amt]) => a + amt, 0n);
  if (total > state.cash && total > 0n) {
    wanted = wanted.map(([s, amt]) => [s, (amt * state.cash) / total]);
  }
  const orders: OrderInput[] = [];
  for (const [symbol, rawAmount] of wanted) {
    const room = state.weightRoom(symbol);
    const amount = rawAmount < room ? rawAmount : room;
    if (amount >= minOrderUnits(state)) {
      orders.push({ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS });
    }
  }
  return orders;
}

function sellOrders(state: BarsState, target: Map<string, number>, current: Map<string, number>, band: number): OrderInput[] {
  const equity = Number(state.equity);
  const orders: OrderInput[] = [];
  for (const symbol of [...current.keys()].sort()) {
    const excess = current.get(symbol)! - (target.get(symbol) ?? 0);
    if (excess <= band) continue;
    const holding = state.positions.get(symbol)!;
    const value = state.value(symbol, holding.qty);
    if (value <= 0n) continue;
    const sellValue = Math.min(Number(value), Math.floor(excess * equity));
    if (BigInt(sellValue) < minOrderUnits(state)) continue;
    const qty = sellValue >= Number(value) * 0.999
      ? holding.qty
      : (holding.qty * BigInt(sellValue)) / value;
    if (qty > 0n) {
      orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
    }
  }
  return orders;
}

await runBars({
  onBatch(state, batch) {
    const fresh = new Set(batch.bars.map((b) => b.symbol));
    const priced = recordCloses(state, fresh);
    if (state.equity > peakEquity) peakEquity = state.equity;
    if (state.warmingUp) return [];
    const bar = state.seq - state.warmupBars;

    if (!started) {
      if (priced.length === 0) return [];
      const each = INITIAL_GROSS / priced.length;
      const target = new Map(priced.map((s) => [s, each]));
      const orders = buyOrders(state, target, new Map(), 0);
      if (orders.length > 0) started = true;
      ordersSent += orders.length;
      return orders;
    }

    if (deferredTarget !== null) {
      const target = deferredTarget;
      deferredTarget = null;
      const band = bar > GUARDRAIL_CHECK_BAR && ordersSent < GUARDRAIL_MIN_ORDERS ? 0 : BAND;
      const orders = buyOrders(state, target, currentWeights(state), band);
      ordersSent += orders.length;
      return orders;
    }

    if (bar < FIRST_REBALANCE || (bar - FIRST_REBALANCE) % REBALANCE_EVERY !== 0) return [];
    // The final window is 72 bars: a rebalance after bar 66 cannot pay for
    // itself there. Longer dev windows still rebalance past bar 72.
    if (bar > 72 - STOP_BEFORE_END && bar < 72) return [];
    let target = targetWeights(priced);
    if (target === null) return [];
    if (peakEquity > 0n && Number(state.equity) < Number(peakEquity) * (1 - DRAWDOWN_BRAKE)) {
      target = new Map([...target].map(([s, w]) => [s, w / 2]));
    }
    const band = bar >= GUARDRAIL_CHECK_BAR && ordersSent < GUARDRAIL_MIN_ORDERS ? 0 : BAND;
    const current = currentWeights(state);
    const sells = sellOrders(state, target, current, band);
    if (sells.length > 0) {
      deferredTarget = target;
      ordersSent += sells.length;
      return sells;
    }
    const orders = buyOrders(state, target, current, band);
    ordersSent += orders.length;
    return orders;
  },
});
