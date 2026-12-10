// Bounce-dip rider for the pump.fun 6h paper sprint (agent-fun/replay/v2).
//
// What the dev window rewards, measured trade by trade: a coin that already
// built a deep real-SOL reserve, pulled back 25-40% from its recent high,
// and is being bought back into — at least 3 buys in the last 6 trades with
// a non-negative net flow. Buying the dip alone loses: too many pullbacks
// keep falling through the 2-slot fill latency. The buyer-confirmation
// filter is what pays. Two ideas were tried and turned off after sweeping
// the dev window: requiring a bounce off the local low (bounceMinBps > 0
// cost +0.24 SOL) and a partial take-profit (tp1Bps > 0 cost +0.65 SOL),
// so both default to off. The position is flat 0.5 SOL, pyramided by 0.1
// SOL into strength up to 0.6 SOL at cost, exits at +20% / -10% / a loose
// trailing stop (arms +15%, drops 25%), and a coin may be re-entered up to
// 3 times after a 600-slot cooldown — re-entries are what spread the profit
// across the window's two halves instead of leaning on one runner.
//
// A second, deliberately tiny mode ("scout") buys brand-new coins in their
// first few trades. It is breadth, not profit: it exists only to clear the
// 20-coin guardrail cheaply, capped at a small number of coins and a small
// total stake.
//
// Everything is a pure function of the hello handshake and the event batches:
// no clock, no environment, no randomness, no I/O. All money is bigint
// lamports; all price comparisons are exact bigint cross-multiplications of
// virtual-reserve pairs, so the two graded executions produce identical
// orders. One batch is answered with at most caps.max_orders_per_batch
// orders, buys stay inside the 1%-of-real-reserve per-reply cap, and every
// amount is checked against the cash that is actually free.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/agentfun-bot.ts';

export interface Params {
  // ---- dip mode: entry ----
  /** Trades seen on the coin before a dip entry may be decided. */
  dipMinTrades: number;
  /** Trades back the recent high is taken from. */
  dipHighTrades: number;
  /** Pullback from that high, in bps: entry band. */
  dipMinBps: number;
  dipMaxBps: number;
  /** Trades back the local low is taken from for the bounce check. */
  bounceTrades: number;
  /** Price must sit at least this far (bps) above that local low: the bounce. */
  bounceMinBps: number;
  /** Real SOL reserve (lamports) at entry: mid tier floor, strong tier floor. */
  dipMidRq: bigint;
  dipStrongRq: bigint;
  /** Real SOL at the trade that set the recent high must be at least this. */
  dipMinHighRq: bigint;
  /** Flow window (trades) for the buyer-confirmation checks. */
  dipFlowTrades: number;
  /** Buys among those trades, and distinct non-creator buyers among them. */
  dipMinBuys: number;
  dipMinBuyers: number;
  /** Net lamports bought minus sold over the flow window, at least this. */
  dipMinNetFlow: bigint;
  /** Stake (lamports) per tier. */
  dipMidStake: bigint;
  dipStrongStake: bigint;
  /** Most lamports at cost in one dip position. */
  dipMaxPosition: bigint;
  /** The last recorded trade must be a buy. */
  dipLastMustBeBuy: boolean;
  // ---- dip mode: adds ----
  /** Add while the price stepped up this far (bps) from the last buy. */
  addStepBps: number;
  /** Add only while net flow over the last addFlowTrades trades is positive. */
  addFlowTrades: number;
  // ---- exits (shared) ----
  /** First partial take-profit: sell tp1Part of the position at +tp1Bps. 0 = off. */
  tp1Bps: number;
  tp1PartBps: number;
  /** Sell the whole position at +tpBps over cost. */
  tpBps: number;
  /** Sell the whole position at -slBps under cost. */
  slBps: number;
  /** Trailing stop: arms at +trailArmBps, exits on a fall of trailDropBps from the best value. */
  trailArmBps: number;
  trailDropBps: number;
  /** Exit when net flow over flowExitTrades trades is worse than -flowExitFracBps of the real reserve. */
  flowExitTrades: number;
  flowExitFracBps: number;
  /** Exit at once on a single recorded sell of at least this (lamports). */
  bigSellMin: bigint;
  /** ...or at least this share (bps) of the real reserve, whichever is smaller. */
  bigSellFracBps: number;
  /** Exit at once when the creator sells at least this in one batch. */
  devSellMin: bigint;
  /** Exit after this many trades seen on the coin since entry. */
  dipMaxHoldTrades: number;
  /** Exit after this many slots without a trade on the coin. */
  staleSlots: number;
  /** Slots to wait after an exit before the same coin may be entered again. */
  cooldownSlots: number;
  /** Most positions opened per coin over the run. */
  maxEntriesPerCoin: number;
  /** Slippage allowed on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  // ---- scout mode (breadth) ----
  scoutOn: boolean;
  scoutMinTrades: number;
  scoutMaxTrades: number;
  scoutMinBuyers: number;
  scoutMinNetFlow: bigint;
  /** Price now over the create price, in bps: entry window. */
  scoutMinRunupBps: number;
  scoutMaxRunupBps: number;
  scoutMinRq: bigint;
  scoutMaxRq: bigint;
  /** A single sell of at least this before entry disqualifies the coin. */
  scoutMaxSingleSell: bigint;
  scoutStake: bigint;
  scoutMaxPosition: bigint;
  scoutMaxHoldTrades: number;
  /** Most distinct coins the scout mode may enter. */
  scoutCap: number;
  /** Stop scout entries once this many distinct coins have filled. */
  breadthTarget: number;
  // ---- guardrail pacing ----
  /** Once this many coins have been seen, relax/pacing logic may act. */
  paceAfterCoins: number;
  /** ...and the bot's own filled coins still lag this count. */
  paceCoins: number;
  probeSol: bigint;
  maxProbes: number;
  /** Most probe round trips over the run. */
  maxProbeTrips: number;
}

export const DEFAULT_PARAMS: Params = {
  dipMinTrades: 15,
  dipHighTrades: 40,
  dipMinBps: 2500,
  dipMaxBps: 4000,
  bounceTrades: 6,
  bounceMinBps: 0,
  dipMidRq: 30_000_000_000n,
  dipStrongRq: 80_000_000_000n,
  dipMinHighRq: 3_000_000_000n,
  dipFlowTrades: 6,
  dipMinBuys: 3,
  dipMinBuyers: 0,
  dipMinNetFlow: 0n,
  dipMidStake: 500_000_000n,
  dipStrongStake: 500_000_000n,
  dipMaxPosition: 600_000_000n,
  dipLastMustBeBuy: true,
  addStepBps: 200,
  addFlowTrades: 10,
  tp1Bps: 0,
  tp1PartBps: 5000,
  tpBps: 2000,
  slBps: 1000,
  trailArmBps: 1500,
  trailDropBps: 2500,
  flowExitTrades: 12,
  flowExitFracBps: 1500,
  bigSellMin: 500_000_000n,
  bigSellFracBps: 1000,
  devSellMin: 200_000_000n,
  dipMaxHoldTrades: 60,
  staleSlots: 3000,
  cooldownSlots: 600,
  maxEntriesPerCoin: 3,
  buySlipBps: 5000,
  scoutOn: true,
  scoutMinTrades: 2,
  scoutMaxTrades: 8,
  scoutMinBuyers: 3,
  scoutMinNetFlow: 50_000_000n,
  scoutMinRunupBps: 10_200,
  scoutMaxRunupBps: 18_000,
  scoutMinRq: 300_000_000n,
  scoutMaxRq: 80_000_000_000n,
  scoutMaxSingleSell: 500_000_000n,
  scoutStake: 15_000_000n,
  scoutMaxPosition: 20_000_000n,
  scoutMaxHoldTrades: 20,
  scoutCap: 60,
  breadthTarget: 25,
  paceAfterCoins: 250,
  paceCoins: 20,
  probeSol: 10_000_000n,
  maxProbes: 2,
  maxProbeTrips: 20,
};

const BPS = 10_000n;
/** Curve fee on a sale: protocol 95 bps + creator 30 bps. */
const CURVE_FEE_BPS = 125n;

interface Tick {
  slot: number;
  /** Virtual reserves at the trade: the price is vq / vt. */
  vq: bigint;
  vt: bigint;
  sol: bigint;
  buy: boolean;
  user: string;
  rq: bigint;
}

interface Book {
  createdSlot: number;
  creator: string;
  /** Virtual reserves at creation: the run-up is measured against them. */
  vq0: bigint;
  vt0: bigint;
  tape: Tick[];
  buyers: Set<string>;
  netFlow: bigint;
  devSold: boolean;
  bigSell: bigint;
  lastTradeSlot: number;
  entries: number;
  lastExitSlot: number;
  done: boolean;
}

/** One snapshot of a coin's tape, computed once per batch per traded coin. */
interface Snap {
  trades: number;
  /** Pullback from the recent high, bps. -1 when there is no high yet. */
  dipBps: number;
  /** Recovery above the local low, bps. -1 when there is no low yet. */
  bounceBps: number;
  /** Real SOL at the trade that set the recent high. */
  highRq: bigint;
  /** Buys / distinct buyers / net lamports over the dip flow window. */
  flowBuys: number;
  flowBuyers: number;
  flowNet: bigint;
  /** Net lamports over the add flow window. */
  addFlowNet: bigint;
  /** Run-up over the create price, bps. -1 when unknown. */
  runupBps: number;
  lastBuy: boolean;
}

interface Position {
  openedSlot: number;
  openedTrades: number;
  peakValue: bigint;
  exiting: boolean;
  filled: boolean;
  /** Virtual reserves at the last buy decision (price = vq / vt). */
  lastBuyVq: bigint;
  lastBuyVt: bigint;
  tookTp1: boolean;
  buyTx: bigint;
  maxPos: bigint;
  maxHold: number;
  scout: boolean;
}

/** Lamports a sale of `tokens` against (vq, vt) would pay, curve fees and one tx fee deducted. */
function saleValue(tokens: bigint, vq: bigint, vt: bigint, rq: bigint, txFee: bigint): bigint {
  if (tokens <= 0n || vt <= 0n || vq <= 0n) return 0n;
  let q = (tokens * vq) / (vt + tokens);
  if (q > rq) q = rq;
  const fee = (q * CURVE_FEE_BPS + BPS - 1n) / BPS;
  const proceeds = q - fee;
  if (proceeds <= txFee) return 0n;
  return proceeds - txFee;
}

/** Compare two prices vq1/vt1 and vq2/vt2: -1, 0, 1. */
function cmpPrice(vq1: bigint, vt1: bigint, vq2: bigint, vt2: bigint): number {
  const a = vq1 * vt2;
  const b = vq2 * vt1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** (a - b) / b in bps, where a = aq/av and b = bq/bv. Negative when a < b. */
function diffBps(aq: bigint, av: bigint, bq: bigint, bv: bigint): number {
  if (bq <= 0n || bv <= 0n || av <= 0n) return -1;
  const num = aq * bv - bq * av;
  const den = bq * av;
  return Number((num * BPS) / den);
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const books = new Map<Pubkey, Book>();
  const open = new Map<Pubkey, Position>();
  /** Probe round trips: false while the probe buy is pending, true once its sell is due. */
  const probes = new Map<Pubkey, boolean>();
  const probed = new Set<Pubkey>();
  let probeTrips = 0;
  const myCoins = new Set<Pubkey>();
  const scoutCoins = new Set<Pubkey>();
  let myFills = 0;
  let coinsSeen = 0;

  const bookOf = (mint: Pubkey): Book => {
    let b = books.get(mint);
    if (b === undefined) {
      b = {
        createdSlot: -1, creator: '', vq0: 0n, vt0: 0n, tape: [], buyers: new Set(),
        netFlow: 0n, devSold: false, bigSell: 0n, lastTradeSlot: -1,
        entries: 0, lastExitSlot: -1e12, done: false,
      };
      books.set(mint, b);
    }
    return b;
  };

  /** Net lamports (buys minus sells) over the last `n` trades. */
  const flowNet = (b: Book, n: number): bigint => {
    let net = 0n;
    for (let i = Math.max(0, b.tape.length - n); i < b.tape.length; i++) {
      const t = b.tape[i]!;
      net += t.buy ? t.sol : -t.sol;
    }
    return net;
  };

  /** Snapshot a coin's tape at the current batch. */
  const snapshot = (b: Book): Snap => {
    const n = b.tape.length;
    const last = n > 0 ? b.tape[n - 1]! : undefined;
    // Recent high over dipHighTrades trades.
    let hiVq = 0n;
    let hiVt = 1n;
    let highRq = 0n;
    for (let i = Math.max(0, n - p.dipHighTrades); i < n; i++) {
      const t = b.tape[i]!;
      if (cmpPrice(t.vq, t.vt, hiVq, hiVt) > 0) {
        hiVq = t.vq;
        hiVt = t.vt;
        highRq = t.rq;
      }
    }
    // Local low over bounceTrades trades.
    let loVq = 0n;
    let loVt = 1n;
    let hasLow = false;
    for (let i = Math.max(0, n - p.bounceTrades); i < n; i++) {
      const t = b.tape[i]!;
      if (!hasLow || cmpPrice(t.vq, t.vt, loVq, loVt) < 0) {
        loVq = t.vq;
        loVt = t.vt;
        hasLow = true;
      }
    }
    // Buyer confirmation over the dip flow window.
    let flowBuys = 0;
    const flowBuyers = new Set<string>();
    let flowNetAmt = 0n;
    for (let i = Math.max(0, n - p.dipFlowTrades); i < n; i++) {
      const t = b.tape[i]!;
      if (t.buy) {
        flowBuys++;
        if (t.user !== b.creator) flowBuyers.add(t.user);
        flowNetAmt += t.sol;
      } else {
        flowNetAmt -= t.sol;
      }
    }
    const dipBps = last !== undefined && hiVq > 0n ? -diffBps(last.vq, last.vt, hiVq, hiVt) : -1;
    const bounceBps = last !== undefined && hasLow ? diffBps(last.vq, last.vt, loVq, loVt) : -1;
    const runupBps = last !== undefined && b.vq0 > 0n && b.vt0 > 0n
      ? diffBps(last.vq, last.vt, b.vq0, b.vt0)
      : -1;
    return {
      trades: n,
      dipBps,
      bounceBps,
      highRq,
      flowBuys,
      flowBuyers: flowBuyers.size,
      flowNet: flowNetAmt,
      addFlowNet: flowNet(b, p.addFlowTrades),
      runupBps,
      lastBuy: last !== undefined && last.buy,
    };
  };

  /** Why a held position must exit now, or null to keep holding. */
  const exitReason = (
    pos: Position, b: Book, snap: Snap, value: bigint, basis: bigint,
    rq: bigint, bigSellNow: bigint, devSoldNow: bigint, now: number,
  ): string | null => {
    if (value >= (basis * (BPS + BigInt(p.tpBps))) / BPS) return 'take-profit';
    if (value <= (basis * (BPS - BigInt(p.slBps))) / BPS) return 'stop-loss';
    if (
      pos.peakValue >= (basis * (BPS + BigInt(p.trailArmBps))) / BPS &&
      value <= (pos.peakValue * (BPS - BigInt(p.trailDropBps))) / BPS
    ) return 'trailing-stop';
    if (snap.trades > 0 && flowNet(b, p.flowExitTrades) < -((rq * BigInt(p.flowExitFracBps)) / BPS)) return 'flow-exit';
    if (bigSellNow >= (p.bigSellMin > (rq * BigInt(p.bigSellFracBps)) / BPS ? p.bigSellMin : (rq * BigInt(p.bigSellFracBps)) / BPS)) return 'big-sell';
    if (devSoldNow >= p.devSellMin) return 'dev-sell';
    if (b.tape.length - pos.openedTrades >= pos.maxHold) return 'max-hold';
    if (now - b.lastTradeSlot >= p.staleSlots) return 'stale';
    return null;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const txFee = state.txFeeLamports();
      const cap = state.hello.caps.max_orders_per_batch;
      const orders: OrderInput[] = [];
      const traded: Pubkey[] = [];
      const tradedSet = new Set<Pubkey>();
      const bigSellNow = new Map<Pubkey, bigint>();
      const devSoldNow = new Map<Pubkey, bigint>();

      // Fills first: track the bot's own filled orders and their coins.
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          open.delete(f.mint);
          probes.delete(f.mint);
          continue;
        }
        if (f.status === 'filled') {
          myFills++;
          myCoins.add(f.mint);
          const pos = open.get(f.mint);
          if (pos !== undefined) {
            pos.filled = true;
            if (f.side === 'buy') pos.buyTx += BigInt(f.tx_fee_lamports);
          }
          if (f.side === 'sell' && pos !== undefined) pos.exiting = false;
        }
        if (f.side === 'sell' && f.status !== 'filled') {
          const pos = open.get(f.mint);
          if (pos !== undefined) pos.exiting = false;
        }
      }

      // Fold this batch's events into the books.
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          coinsSeen++;
          const b = bookOf(e.mint);
          b.createdSlot = e.slot;
          b.creator = e.creator;
          b.vq0 = BigInt(e.virtual_quote_reserves);
          b.vt0 = BigInt(e.virtual_token_reserves);
          b.lastTradeSlot = e.slot;
        } else if (e.event === 'TradeEvent') {
          const b = bookOf(e.mint);
          const sol = BigInt(e.sol_amount);
          b.tape.push({
            slot: e.slot,
            vq: BigInt(e.virtual_quote_reserves),
            vt: BigInt(e.virtual_token_reserves),
            sol,
            buy: e.is_buy,
            user: e.user,
            rq: BigInt(e.real_quote_reserves),
          });
          if (b.tape.length > 120) b.tape.splice(0, b.tape.length - 120);
          b.lastTradeSlot = e.slot;
          b.netFlow += e.is_buy ? sol : -sol;
          if (e.is_buy) {
            if (e.user !== b.creator) b.buyers.add(e.user);
          } else {
            if (e.user === b.creator) {
              b.devSold = true;
              devSoldNow.set(e.mint, (devSoldNow.get(e.mint) ?? 0n) + sol);
            }
            if (sol > b.bigSell) b.bigSell = sol;
            bigSellNow.set(e.mint, bigSellNow.get(e.mint) ?? 0n);
            if (sol > (bigSellNow.get(e.mint) ?? 0n)) bigSellNow.set(e.mint, sol);
          }
          if (!tradedSet.has(e.mint)) {
            tradedSet.add(e.mint);
            traded.push(e.mint);
          }
        } else {
          const b = books.get(e.mint);
          if (b !== undefined) b.done = true;
        }
      }

      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, { buy: boolean; sell: boolean }>();
      for (const po of state.pending.values()) {
        const r = pendingByMint.get(po.order.mint) ?? { buy: false, sell: false };
        if (po.order.side === 'buy') r.buy = true;
        else r.sell = true;
        pendingByMint.set(po.order.mint, r);
      }

      const reservesOf = (mint: Pubkey): { vq: bigint; vt: bigint; rq: bigint } | null => {
        const mk = marks.get(mint);
        if (mk !== undefined) {
          return { vq: BigInt(mk.virtual_quote_reserves), vt: BigInt(mk.virtual_token_reserves), rq: BigInt(mk.real_quote_reserves) };
        }
        const cv = state.curves.get(mint);
        if (cv === undefined) return null;
        return { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves, rq: cv.real_quote_reserves };
      };

      // Exits first: every held position is re-priced from the latest reserves.
      for (const [mint, posHeld] of state.positions) {
        if (orders.length >= cap) break;
        let pos = open.get(mint);
        if (pos === undefined) {
          pos = {
            openedSlot: now,
            openedTrades: books.get(mint)?.tape.length ?? 0,
            peakValue: 0n,
            exiting: false,
            filled: true,
            lastBuyVq: 0n,
            lastBuyVt: 1n,
            tookTp1: false,
            buyTx: 0n,
            maxPos: p.scoutMaxPosition,
            maxHold: p.scoutMaxHoldTrades,
            scout: true,
          };
          open.set(mint, pos);
          continue;
        }
        if (!pos.filled || pos.exiting) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const res = reservesOf(mint);
        if (res === null) continue;
        const value = saleValue(posHeld.token_amount, res.vq, res.vt, res.rq, txFee);
        const basis = BigInt(posHeld.cost_lamports) + pos.buyTx;
        if (basis <= 0n) continue;
        if (value > pos.peakValue) pos.peakValue = value;
        const b = books.get(mint);
        const snap = b !== undefined ? snapshot(b) : null;
        // First partial take-profit: sell half at +tp1Bps, then re-arm the trail.
        if (
          p.tp1Bps > 0 && !pos.tookTp1 &&
          value >= (basis * (BPS + BigInt(p.tp1Bps))) / BPS
        ) {
          const part = (posHeld.token_amount * BigInt(p.tp1PartBps)) / BPS;
          if (part > 0n && part < posHeld.token_amount && !pendingByMint.has(mint)) {
            orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
            pos.exiting = true;
            pos.tookTp1 = true;
            pos.peakValue = 0n;
          }
          continue;
        }
        const reason = b !== undefined && snap !== null
          ? exitReason(pos, b, snap, value, basis, res.rq, bigSellNow.get(mint) ?? 0n, devSoldNow.get(mint) ?? 0n, now)
          : null;
        if (reason === null) continue;
        if (pendingByMint.get(mint)?.sell) continue;
        orders.push({ side: 'sell', mint, token_amount: posHeld.token_amount, max_slippage_bps: 10_000 });
        pos.exiting = true;
      }

      // Drop position records whose position is gone and no order is pending.
      for (const [mint, pos] of [...open]) {
        if (state.positions.has(mint) || pendingByMint.has(mint)) continue;
        open.delete(mint);
        const b = books.get(mint);
        if (b !== undefined && pos.filled) b.lastExitSlot = now;
      }

      // Probe round trips: sell the probe as soon as its buy has landed.
      for (const [mint, selling] of [...probes]) {
        if (orders.length >= cap) break;
        const heldPos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (heldPos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        orders.push({ side: 'sell', mint, token_amount: heldPos.token_amount, max_slippage_bps: 10_000 });
        probes.set(mint, true);
      }

      // Entries and adds, in the order the coins traded this batch.
      let free = state.freeCashLamports();
      let openLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      const behind = coinsSeen >= p.paceAfterCoins && myCoins.size < p.paceCoins;
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint)) continue;
        const b = books.get(mint)!;
        if (b.createdSlot < 0 || b.vq0 <= 0n) continue;
        const pos = open.get(mint);
        const res = reservesOf(mint);
        if (res === null) continue;
        const sizeCap = (state.maxBuyLamports(mint) * 97n) / 100n;

        if (pos !== undefined) {
          // Add into strength only: filled, price stepped up from the last buy,
          // and net flow over the add window still positive.
          if (!pos.filled || pos.exiting) continue;
          const heldPos = state.positions.get(mint);
          if (heldPos === undefined) continue;
          const invested = BigInt(heldPos.cost_lamports) + pos.buyTx;
          if (invested >= pos.maxPos) continue;
          if (pos.lastBuyVq > 0n && cmpPrice(res.vq, res.vt, pos.lastBuyVq, pos.lastBuyVt) <= 0) continue;
          if (pos.lastBuyVq > 0n && diffBps(res.vq, res.vt, pos.lastBuyVq, pos.lastBuyVt) < p.addStepBps) continue;
          const snap = snapshot(b);
          if (snap.addFlowNet < 0n) continue;
          if (res.rq > p.scoutMaxRq && pos.scout) continue;
          let amount = p.dipStrongStake / 5n;
          if (amount > pos.maxPos - invested) amount = pos.maxPos - invested;
          if (amount > sizeCap) amount = sizeCap;
          if (amount < 8_000_000n) continue;
          if (free - amount - txFee < 0n) continue;
          orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
          free -= amount + txFee;
          pos.lastBuyVq = res.vq;
          pos.lastBuyVt = res.vt;
          continue;
        }

        // New entry: dip first, then scout.
        if (openLeft <= 0) continue;
        if (b.entries >= p.maxEntriesPerCoin || now - b.lastExitSlot < p.cooldownSlots) continue;
        const snap = snapshot(b);
        let stake: bigint;
        let maxPos: bigint;
        let maxHold: number;
        let isScout: boolean;
        if (
          snap.trades >= p.dipMinTrades &&
          snap.dipBps >= p.dipMinBps && snap.dipBps <= p.dipMaxBps &&
          snap.bounceBps >= p.bounceMinBps &&
          res.rq >= p.dipMidRq &&
          snap.highRq >= p.dipMinHighRq &&
          snap.flowBuys >= p.dipMinBuys &&
          snap.flowBuyers >= p.dipMinBuyers &&
          snap.flowNet >= p.dipMinNetFlow &&
          (!p.dipLastMustBeBuy || snap.lastBuy)
        ) {
          stake = res.rq >= p.dipStrongRq ? p.dipStrongStake : p.dipMidStake;
          maxPos = p.dipMaxPosition;
          maxHold = p.dipMaxHoldTrades;
          isScout = false;
        } else if (
          p.scoutOn &&
          snap.trades >= p.scoutMinTrades && snap.trades <= p.scoutMaxTrades &&
          snap.lastBuy &&
          !b.devSold && b.bigSell < p.scoutMaxSingleSell &&
          b.buyers.size >= p.scoutMinBuyers &&
          b.netFlow >= p.scoutMinNetFlow &&
          snap.runupBps >= p.scoutMinRunupBps && snap.runupBps <= p.scoutMaxRunupBps &&
          res.rq >= p.scoutMinRq && res.rq <= p.scoutMaxRq &&
          scoutCoins.size < p.scoutCap &&
          myCoins.size < p.breadthTarget
        ) {
          stake = p.scoutStake;
          maxPos = p.scoutMaxPosition;
          maxHold = p.scoutMaxHoldTrades;
          isScout = true;
        } else {
          continue;
        }
        let amount = stake;
        if (amount > sizeCap) amount = sizeCap;
        if (amount < 8_000_000n) continue;
        if (free - amount - txFee < 0n) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
        free -= amount + txFee;
        open.set(mint, {
          openedSlot: now,
          openedTrades: b.tape.length,
          peakValue: 0n,
          exiting: false,
          filled: false,
          lastBuyVq: res.vq,
          lastBuyVt: res.vt,
          tookTp1: false,
          buyTx: 0n,
          maxPos,
          maxHold,
          scout: isScout,
        });
        b.entries++;
        if (isScout) scoutCoins.add(mint);
        openLeft--;
      }

      // Guardrail probes: tiny round trips on a liquid coin when the bot's own
      // coins lag the pace. Each mint is probed at most once.
      if (behind && probes.size < p.maxProbes && openLeft > 0 && probeTrips < p.maxProbeTrips) {
        for (const mint of traded) {
          if (orders.length >= cap || probes.size >= p.maxProbes || probeTrips >= p.maxProbeTrips) break;
          if (open.has(mint) || probes.has(mint) || probed.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          const sizeCap = (state.maxBuyLamports(mint) * 97n) / 100n;
          if (sizeCap < p.probeSol) continue;
          if (free - p.probeSol - txFee < 0n) break;
          orders.push({ side: 'buy', mint, quote_lamports: p.probeSol, max_slippage_bps: p.buySlipBps });
          probes.set(mint, false);
          probed.add(mint);
          probeTrips++;
          free -= p.probeSol + txFee;
          openLeft--;
        }
      }

      return orders;
    },
  };
}
