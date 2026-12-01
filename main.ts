// Staircase trend rider for the cbBTC 1-minute scalp race.
//
// Idea: the pool is thin and 1-minute noise is large, so a round trip only
// pays when the bot rides a real swing. The bot scales into a trend in
// $100 steps (at most ten steps, the whole $1,000), lets winners run under
// a wide trailing stop, banks half of a position once it is up a full
// percent, and buys small pullbacks while the hour trend is still up.
// Exits are split over up to four replies so one exit does not pay the impact
// of the whole position at a single open.
//
// Everything here is integer math on the harness's own numbers: no clock,
// no randomness, no network, no environment reads. The same bars always
// produce the same orders.
import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const TRANCHE = 100_000_000n; // $100 in micro-USDC, the minimum buy
const MAX_TRANCHES = 10n; // ten tranches is the whole starting capital
const MIN_NOTIONAL = 100_000_000n; // a sell below this is refused
const SLIP_BPS = 300; // generous cap: 1-minute moves here stay far below it

// Entry gates, all in basis points of close-to-close return.
const MOM_R10 = 22n; // 10-bar return for a plain momentum step-in
const MOM_R30 = 15n; // 30-bar return confirming the same move
const BURST_R5 = 25n; // a sharp 5-bar burst is enough when the hour is strong
const BURST_R60 = 50n;
const DIP_R5 = -15n; // pullback depth that invites one more tranche
const DIP_R60 = 10n; // ...only while the 60-bar trend is still positive

// Exit gates, all in basis points.
const TRAIL_BPS = 50n; // give back this much from the peak, then leave
const STOP_BPS = 20n; // hard stop below the average entry price
const TAKE_PROFIT_BPS = 90n; // bank half the position once up 0.9%
const MAX_HOLD_BARS = 240; // stale ride: leave if the 30-bar trend turned
const COOLDOWN_BARS = 3; // bars to sit out after a full exit
const EXIT_CHUNKS = 4; // replies a full exit is split over
const HISTORY_BARS = 61; // longest lookback (60) plus the current close

// ------------------------------------------------------------------ state
// Closes arrive as raw price integers (price_scale 5). Keeping the last 61
// is enough for every return the strategy reads.
const closes: bigint[] = [];
let peakClose = 0n; // highest close since the current position opened
let entrySeq = -1; // batch seq where the current position first appeared
let prevQty = 0n; // position size on the previous batch
let coolUntilSeq = -1; // no new entries before this batch seq
let exitChunksLeft = 0; // chunks still to send of an exit in progress

// Return in bps between the close `back` bars ago and the latest close.
// Returns null until that much history exists.
function retBps(back: number): bigint | null {
  if (closes.length <= back) return null;
  const oldC = closes[closes.length - 1 - back]!;
  const newC = closes[closes.length - 1]!;
  if (oldC <= 0n) return null;
  return ((newC - oldC) * 10_000n) / oldC;
}

// Average entry price of the held position, in raw price units, recovered
// from the harness's own cost figure: value = qty * price / 10^7 for this
// symbol's scales, so price = cost * 10^7 / qty.
function avgEntryPrice(state: BarsState): bigint | null {
  const pos = state.positions.get(SYMBOL);
  if (pos === undefined || pos.qty <= 0n) return null;
  return (pos.cost * 10_000_000n) / pos.qty;
}

// Ceiling division for splitting a quantity into equal-ish chunks.
function ceilDiv(a: bigint, b: bigint): bigint {
  return (a + b - 1n) / b;
}

// ------------------------------------------------------------- sell sizing
// Pick the quantity for one chunk of an exit. The chunk must stay worth at
// least the minimum notional at the latest close; when the position is too
// small to split safely, the whole position goes in one order.
function chunkQty(state: BarsState, qty: bigint, chunksLeft: bigint): bigint {
  if (chunksLeft <= 1n) return qty;
  const chunk = ceilDiv(qty, chunksLeft);
  if (state.value(SYMBOL, chunk) < MIN_NOTIONAL) return qty;
  return chunk;
}

// How many replies a fresh full exit should be split over. Four chunks
// only when each chunk stays comfortably above the minimum notional; fewer
// when the position is smaller; one when it is barely above the minimum.
function exitChunkCount(posValue: bigint): bigint {
  if (posValue >= 480_000_000n) return 4n;
  if (posValue >= 360_000_000n) return 3n;
  if (posValue >= 240_000_000n) return 2n;
  return 1n;
}

// One sell order for `qty` units of the symbol.
function sellOrder(qty: bigint): OrderInput {
  return { side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: SLIP_BPS };
}

// One buy order for a single $100 tranche.
function buyOrder(): OrderInput {
  return { side: 'buy', symbol: SYMBOL, notional_quote_units: TRANCHE, max_slippage_bps: SLIP_BPS };
}

// ------------------------------------------------------------------- exits
// Decide this batch's exit, if any. Returns the orders to send, or null
// when the position should be left alone this bar.
function decideExit(state: BarsState, qty: bigint, close: bigint): OrderInput[] | null {
  const posValue = state.value(SYMBOL, qty);
  const entry = avgEntryPrice(state);
  if (entry === null) return null;

  // An exit already in progress: keep sending its chunks, one per reply,
  // until the position is gone. If the chunk counter ran out while a stub
  // is still held (a chunk was refused), fall through and re-decide.
  if (exitChunksLeft > 0) {
    const chunk = chunkQty(state, qty, BigInt(exitChunksLeft));
    exitChunksLeft -= 1;
    if (chunk >= qty) {
      exitChunksLeft = 0;
      return [sellOrder(qty)];
    }
    return [sellOrder(chunk)];
  }

  const gainBps = ((close - entry) * 10_000n) / entry;
  const trailDropBps = peakClose > 0n ? ((close - peakClose) * 10_000n) / peakClose : 0n;

  // Bank half once the ride is up a full percent. The remaining half keeps
  // riding under the trailing stop, and the peak restarts at this close so
  // the trail does not fire on the move already banked.
  if (gainBps >= TAKE_PROFIT_BPS && posValue >= 240_000_000n) {
    const half = qty / 2n;
    if (state.value(SYMBOL, half) >= MIN_NOTIONAL && half > 0n && half < qty) {
      peakClose = close;
      return [sellOrder(half)];
    }
  }

  // Leave on the trailing stop, on the hard stop, or when a stale ride's
  // 30-bar trend has turned against it.
  const r30 = retBps(30);
  const stale = entrySeq >= 0 && state.seq - entrySeq >= MAX_HOLD_BARS && r30 !== null && r30 < 0n;
  if (trailDropBps <= -TRAIL_BPS || gainBps <= -STOP_BPS || stale) {
    const chunks = exitChunkCount(posValue);
    if (chunks <= 1n) return [sellOrder(qty)];
    exitChunksLeft = Number(chunks) - 1;
    return [sellOrder(chunkQty(state, qty, chunks))];
  }
  return null;
}

// ------------------------------------------------------------------ entries
// Decide this batch's entry, if any: at most one $100 tranche per reply.
function decideEntry(state: BarsState, qty: bigint, bar: { o: string; c: string }): OrderInput[] | null {
  if (state.seq < coolUntilSeq) return null;
  if (state.cash < TRANCHE) return null;
  if (state.weightRoom(SYMBOL) < TRANCHE) return null;

  const posValue = state.value(SYMBOL, qty);
  const tranches = posValue / TRANCHE;
  if (tranches >= MAX_TRANCHES) return null;

  const r5 = retBps(5);
  const r10 = retBps(10);
  const r30 = retBps(30);
  const r60 = retBps(60);
  if (r5 === null || r10 === null || r30 === null || r60 === null) return null;

  const upBar = BigInt(bar.c) > BigInt(bar.o);
  const momentum = r10 >= MOM_R10 && r30 >= MOM_R30 && upBar;
  const burst = r5 >= BURST_R5 && r60 >= BURST_R60;
  const dip = qty > 0n && r5 <= DIP_R5 && r60 >= DIP_R60;
  if (momentum || burst || dip) return [buyOrder()];
  return null;
}

// ------------------------------------------------------------------ driver
await runBars({
  onBatch(state, batch) {
    if (state.warmingUp) return [];
    const bar = state.latest.get(SYMBOL);
    if (bar === undefined) return [];
    const close = BigInt(bar.c);
    closes.push(close);
    if (closes.length > HISTORY_BARS) closes.shift();

    const pos = state.positions.get(SYMBOL);
    const qty = pos === undefined ? 0n : pos.qty;

    // Track the position's life: a fresh position starts the peak and the
    // hold clock at this close; an emptied one starts the cooldown.
    if (prevQty === 0n && qty > 0n) {
      peakClose = close;
      entrySeq = state.seq;
    } else if (qty > 0n && close > peakClose) {
      peakClose = close;
    }
    if (prevQty > 0n && qty === 0n) {
      peakClose = 0n;
      entrySeq = -1;
      exitChunksLeft = 0;
      coolUntilSeq = state.seq + COOLDOWN_BARS;
    }
    prevQty = qty;

    if (qty > 0n) {
      const exit = decideExit(state, qty, close);
      if (exit !== null) return exit;
    }
    return decideEntry(state, qty, bar) ?? [];
  },
});
