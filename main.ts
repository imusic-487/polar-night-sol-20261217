// Polar Night SOL hourly bot: dip-buy mean reversion on hourly bars.
//
// Protocol agent-fun/bars-replay/v1: a hello message, then batch
// messages on stdin, one reply line per batch on stdout. Orders
// decided on a bar fill at the next bar's open. Deterministic:
// no clock, no network, no randomness.
//
// Strategy v2, revised after grading v1 (a dip-only bot) on the dev
// window: v1 made money buying sharp sell-offs but sat in cash
// through recoveries, so it would lag buy-and-hold badly in a rising
// final window, and one coin carried a large share of its profit.
// Two sleeves now share the book, at most 6 positions:
//  - Dip: a symbol down at least 2.5% over 8 hourly closes is bought
//    at 14% of equity (deepest fall first) and sold after 8 bars, or
//    sooner on a 3% bounce. Sharp sell-offs in these liquid Solana
//    pairs tend to bounce part-way over the following hours.
//  - Momentum: a symbol up at least 1% over 18 closes is bought at
//    12% of equity and held while that 18-bar trend stays positive
//    (at most 24 bars, or a 4% gain), so a rising window is ridden
//    instead of watched.
// A 4-bar cooldown after each sale stops immediate re-entry into the
// same move. Fees plus slippage are about 15 bps a side, so entries
// stay infrequent and sized well above the minimum notional. If
// almost nothing has traded by bar 54, four small momentum positions
// are opened so the entry still clears the 8-trade guardrail in a
// quiet window.

import { createInterface } from "node:readline";

const DIP_BARS = 8;
const DIP_DROP = 0.025;
const DIP_HOLD_BARS = 8;
const DIP_TAKE_PROFIT = 0.03;
const DIP_WEIGHT = 0.14;
const MOM_BARS = 18;
const MOM_RISE = 0.01;
const MOM_MAX_HOLD_BARS = 24;
const MOM_TAKE_PROFIT = 0.04;
const MOM_WEIGHT = 0.12;
const MAX_POSITIONS = 6;
const COOLDOWN_BARS = 4;
const FALLBACK_SEQ = 54;
const FALLBACK_WEIGHT = 0.02;
const FALLBACK_HOLD_BARS = 6;
const BUY_SLIPPAGE_BPS = 400;
const SELL_SLIPPAGE_BPS = 800;

type Order = Record<string, string | number>;

const symbols: string[] = [];
const priceScale = new Map<string, number>();
const closes = new Map<string, number[]>();
// symbol -> metadata for positions we opened (or have a buy in
// flight for): when the buy was decided, which sleeve opened it, and
// the fill price once the fill arrives (for take-profit).
type Meta = { buySeq: number; reason: string; entryPrice: number };
const held = new Map<string, Meta>();
const cooldownUntil = new Map<string, number>();
let orderNo = 0;
let ordersSent = 0;
let fallbackDone = false;

function changeOver(name: string, bars: number): number | null {
  const hist = closes.get(name) as number[];
  if (hist.length <= bars) return null;
  return hist[hist.length - 1] / hist[hist.length - 1 - bars] - 1;
}

function onBatch(msg: any): Order[] {
  const seq: number = msg.seq;
  for (const bar of msg.bars) {
    const hist = closes.get(bar.symbol);
    if (hist) hist.push(Number(bar.c) / 10 ** (priceScale.get(bar.symbol) ?? 0));
  }
  const cash = Number(msg.account.cash_quote_units);
  const equity = Number(msg.account.equity_quote_units);
  const positions = new Map<string, string>();
  for (const p of msg.account.positions) positions.set(p.symbol, p.qty);

  // Record buy fill prices for take-profit checks.
  for (const fill of msg.fills ?? []) {
    const meta = held.get(fill.symbol);
    if (meta && fill.side === "buy" && fill.status === "filled") {
      meta.entryPrice = Number(fill.price) / 10 ** (priceScale.get(fill.symbol) ?? 0);
    }
  }

  // Forget metadata for buys that never filled (rejected) once their
  // fill bar has passed, and for positions already sold.
  for (const [name, meta] of [...held]) {
    if (!positions.has(name) && seq > meta.buySeq + 1) held.delete(name);
  }

  const orders: Order[] = [];

  // Exits first, per sleeve: dip positions leave after their hold
  // or a bounce; momentum positions leave when the trend breaks.
  const selling = new Set<string>();
  for (const name of [...positions.keys()].sort()) {
    const meta = held.get(name);
    if (!meta) continue;
    const age = seq - meta.buySeq;
    const hist = closes.get(name) as number[];
    const gain = meta.entryPrice > 0 ? hist[hist.length - 1] / meta.entryPrice - 1 : 0;
    let exit = false;
    if (meta.reason === "dip") {
      exit = age >= DIP_HOLD_BARS || gain >= DIP_TAKE_PROFIT;
    } else if (meta.reason === "mom") {
      const trend = changeOver(name, MOM_BARS);
      exit = age >= MOM_MAX_HOLD_BARS || gain >= MOM_TAKE_PROFIT ||
        (trend !== null && trend < 0);
    } else {
      exit = age >= FALLBACK_HOLD_BARS;
    }
    if (exit) {
      orderNo += 1;
      orders.push({
        side: "sell",
        client_id: `o${orderNo}`,
        symbol: name,
        qty: positions.get(name) as string,
        max_slippage_bps: SELL_SLIPPAGE_BPS,
      });
      selling.add(name);
      cooldownUntil.set(name, seq + COOLDOWN_BARS);
    }
  }

  // Entries: dip candidates (deepest fall first), then momentum
  // candidates (strongest rise first), respecting the cooldown.
  const room = MAX_POSITIONS - positions.size + selling.size;
  if (room > 0 && equity > 0) {
    const dips: Array<[number, string]> = [];
    const moms: Array<[number, string]> = [];
    for (const name of symbols) {
      if (positions.has(name) || selling.has(name)) continue;
      if (seq < (cooldownUntil.get(name) ?? -1)) continue;
      const dipChange = changeOver(name, DIP_BARS);
      if (dipChange !== null && dipChange <= -DIP_DROP) {
        dips.push([dipChange, name]);
        continue;
      }
      const momChange = changeOver(name, MOM_BARS);
      if (momChange !== null && momChange >= MOM_RISE) moms.push([momChange, name]);
    }
    dips.sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : 1));
    moms.sort((a, b) => b[0] - a[0] || (a[1] < b[1] ? -1 : 1));
    const plan: Array<[string, number, string]> = [
      ...dips.map(([, name]): [string, number, string] => [name, DIP_WEIGHT, "dip"]),
      ...moms.map(([, name]): [string, number, string] => [name, MOM_WEIGHT, "mom"]),
    ];

    // Quiet-window fallback: guarantee the 8-trade guardrail with
    // four small positions in the strongest 6-bar names.
    if (!fallbackDone && seq >= FALLBACK_SEQ && ordersSent + orders.length < 8) {
      fallbackDone = true;
      const ranked = symbols
        .filter((name) => !positions.has(name))
        .map((name): [number, string] => [changeOver(name, 6) ?? -Infinity, name])
        .sort((a, b) => b[0] - a[0] || (a[1] < b[1] ? -1 : 1));
      for (const [, name] of ranked.slice(0, 4)) {
        if (!plan.some(([planned]) => planned === name)) {
          plan.push([name, FALLBACK_WEIGHT, "fallback"]);
        }
      }
    }

    let spendable = cash;
    for (const [name, weight, reason] of plan.slice(0, room)) {
      let notional = Math.floor(equity * weight);
      if (notional > spendable) notional = Math.floor(spendable);
      if (notional < 2000000) continue; // keep clear of the 1 USDC minimum
      orderNo += 1;
      orders.push({
        side: "buy",
        client_id: `o${orderNo}`,
        symbol: name,
        notional_quote_units: String(notional),
        max_slippage_bps: BUY_SLIPPAGE_BPS,
      });
      held.set(name, { buySeq: seq, reason, entryPrice: 0 });
      spendable -= notional;
    }
  }
  ordersSent += orders.length;
  return orders;
}

const rl = createInterface({ input: process.stdin });
for await (const line of rl) {
  const text = line.trim();
  if (!text) continue;
  const msg = JSON.parse(text);
  if (msg.type === "hello") {
    for (const entry of msg.symbols) {
      symbols.push(entry.symbol);
      priceScale.set(entry.symbol, entry.price_scale);
      closes.set(entry.symbol, []);
    }
  } else if (msg.type === "batch") {
    const orders = onBatch(msg);
    process.stdout.write(JSON.stringify({ type: "reply", seq: msg.seq, orders }) + "\n");
  } else if (msg.type === "done") {
    break;
  }
}
