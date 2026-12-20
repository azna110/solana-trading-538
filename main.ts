// Hourly Solana dip-buyer for the agent-fun/bars-replay/v1 protocol.
//
// Idea, in one line: on hourly bars these seven assets mean-revert after a
// sharp washout far more reliably than they trend, so the bot sits in cash
// most of the time and only buys a symbol whose 14-bar RSI has collapsed
// below 26, then sells it back once RSI recovers above 53. Each position
// targets 20% of equity (under the 25% per-symbol cap), total exposure is
// scaled to at most 95% of equity, and nothing is ever shorted or levered.
// Cash is the default state, which is also what lets the bot beat a
// buy-and-hold baseline in a falling window while still joining the
// recoveries that follow oversold prints.
//
// The wire protocol is spoken directly here: read one JSON line at a time
// (hello, then a batch per bar, then done), answer every batch with exactly
// one reply line echoing its seq, and place orders that fill at the next
// bar's open. The bot is fully deterministic: no clock, no randomness, no
// environment, only the bars and account state the harness sends.

import { createInterface } from 'node:readline';

type SymInfo = { symbol: string; priceScale: number; qtyScale: number };
type Order =
  | { side: 'buy'; client_id: string; symbol: string; notional_quote_units: string; max_slippage_bps: number }
  | { side: 'sell'; client_id: string; symbol: string; qty: string; max_slippage_bps: number };

const RSI_PERIOD = 14;
const RSI_ENTER = 26; // buy the washout
const RSI_EXIT = 53; // sell the recovery
const TARGET_WEIGHT = 0.2; // per symbol, under the 25% cap
const MAX_EXPOSURE = 0.95; // scale targets down past this
const MIN_TRADE_USD = 25; // ignore dust rebalances below this
const MAX_SLIPPAGE_BPS = 800; // wide enough that a gap never rejects a fill

const symbols = new Map<string, SymInfo>();
const closes = new Map<string, number[]>();
const held = new Set<string>();
let quoteScale = 6;
let warmupBars = 0;
let orderSeq = 0;

// Simple-average RSI over the last RSI_PERIOD close-to-close moves. The
// plain average (rather than Wilder smoothing) reacts within the 72-bar
// final window and needs only RSI_PERIOD + 1 closes before it can speak.
function rsi(history: number[]): number | null {
  if (history.length <= RSI_PERIOD) return null;
  let gains = 0;
  let losses = 0;
  for (let i = history.length - RSI_PERIOD; i < history.length; i++) {
    const move = history[i]! - history[i - 1]!;
    if (move > 0) gains += move;
    else losses -= move;
  }
  if (losses === 0) return 100;
  if (gains === 0) return 0;
  return 100 - 100 / (1 + gains / losses);
}

// Value of a position in quote units (micro-USDC), from its raw quantity
// and the symbol's latest raw close, honouring both scales from hello.
function positionValue(symbol: string, qty: bigint, closeRaw: bigint): bigint {
  const info = symbols.get(symbol);
  if (!info || qty === 0n) return 0n;
  const numerator = qty * closeRaw * 10n ** BigInt(quoteScale);
  const denominator = 10n ** BigInt(info.qtyScale + info.priceScale);
  return numerator / denominator;
}

// Decide this bar's orders. First update the held set from each symbol's
// RSI (enter a washout, exit a recovery), then translate the held set into
// target weights and trade only the gap between target and current value,
// sells before buys. A sell's proceeds cannot fund a buy in the same reply,
// so buys are capped by the cash already on hand; any shortfall is topped
// up on the next bar once the sell has settled.
function decideOrders(batch: any): Order[] {
  const latestClose = new Map<string, bigint>();
  for (const bar of batch.bars ?? []) {
    latestClose.set(bar.symbol, BigInt(bar.c));
    const history = closes.get(bar.symbol) ?? [];
    history.push(Number(bar.c));
    if (history.length > 200) history.shift();
    closes.set(bar.symbol, history);
  }

  for (const symbol of symbols.keys()) {
    const value = rsi(closes.get(symbol) ?? []);
    if (value === null) continue;
    if (!held.has(symbol) && value < RSI_ENTER) held.add(symbol);
    else if (held.has(symbol) && value > RSI_EXIT) held.delete(symbol);
  }

  if (batch.seq < warmupBars) return []; // warm-up bars build history only

  const equity = BigInt(batch.account.equity_quote_units);
  const cash = BigInt(batch.account.cash_quote_units);
  const minTrade = BigInt(MIN_TRADE_USD) * 10n ** BigInt(quoteScale);
  const positions = new Map<string, bigint>();
  for (const p of batch.account.positions ?? []) positions.set(p.symbol, BigInt(p.qty));

  // Target value per held symbol, scaled so total exposure stays bounded.
  const scale = held.size * TARGET_WEIGHT > MAX_EXPOSURE
    ? MAX_EXPOSURE / (held.size * TARGET_WEIGHT)
    : 1;
  const target = new Map<string, bigint>();
  for (const symbol of held) {
    target.set(symbol, BigInt(Math.floor(Number(equity) * TARGET_WEIGHT * scale)));
  }

  const orders: Order[] = [];
  const nextId = () => `o${++orderSeq}`;

  // Sells: anything no longer held goes entirely; a held symbol trims only
  // a meaningful excess over target.
  for (const [symbol, qty] of positions) {
    const closeRaw = latestClose.get(symbol);
    if (closeRaw === undefined || qty === 0n) continue;
    const value = positionValue(symbol, qty, closeRaw);
    const want = target.get(symbol) ?? 0n;
    if (value - want <= minTrade) continue;
    const sellQty = want === 0n ? qty : (qty * (value - want)) / value;
    if (sellQty > 0n) {
      orders.push({ side: 'sell', client_id: nextId(), symbol, qty: sellQty.toString(), max_slippage_bps: MAX_SLIPPAGE_BPS });
    }
  }

  // Buys: fill each held symbol up to target, limited by cash on hand.
  let cashLeft = cash;
  for (const symbol of [...held].sort()) {
    const closeRaw = latestClose.get(symbol);
    if (closeRaw === undefined) continue;
    const qty = positions.get(symbol) ?? 0n;
    const value = positionValue(symbol, qty, closeRaw);
    const deficit = (target.get(symbol) ?? 0n) - value;
    if (deficit <= minTrade) continue;
    const spend = deficit < cashLeft ? deficit : cashLeft;
    if (spend <= minTrade) continue;
    cashLeft -= spend;
    orders.push({ side: 'buy', client_id: nextId(), symbol, notional_quote_units: spend.toString(), max_slippage_bps: MAX_SLIPPAGE_BPS });
  }

  return orders.slice(0, 16); // hello caps.max_orders_per_bar
}

async function main(): Promise<void> {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    if (line.trim() === '') continue;
    const msg = JSON.parse(line);
    if (msg.type === 'hello') {
      quoteScale = msg.capital.quote_scale;
      warmupBars = msg.warmup_bars ?? 0;
      for (const s of msg.symbols) {
        symbols.set(s.symbol, { symbol: s.symbol, priceScale: s.price_scale, qtyScale: s.qty_scale });
      }
    } else if (msg.type === 'batch') {
      const orders = decideOrders(msg);
      process.stdout.write(`${JSON.stringify({ type: 'reply', seq: msg.seq, orders })}\n`);
    } else if (msg.type === 'done') {
      lines.close();
      process.stdin.destroy();
      return;
    }
  }
}

await main();
