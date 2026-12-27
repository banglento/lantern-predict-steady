// Lantern Predict Steady — live bot for make.fun predicted-predictions-week-01.
//
// Strategy in one line: buy a diversified basket of near-certain binary
// contracts that resolve on or before 2027-01-01, in two staged tranches,
// sized so no single surprise can hurt the account, then stop touching it.
//
// Why: the race is scored by MPPM(gamma = 10), which taxes variance far more
// than it rewards return. A contract bought at 0.97 that settles at 1.00 is a
// small, steady gain; the same contract at ten times the size is a coin flip
// against a -100% tail. So every position here is 0.8-1.6% of equity, the
// whole basket targets 18.6% of equity, and the rest stays in cash.
//
// Prices: predicted.gg serves no quotes, so the bot reads the public
// Polymarket gamma API (no key) and only buys while the side's ask sits
// inside a per-contract band chosen when the basket was built (2026-12-27).
// If a price has collapsed out of its band, news has probably broken and the
// bot skips that contract instead of catching it.
//
// Every race order is tagged client_order_id = "mf1.<commit8>.<n>" with a
// stable n per tranche+contract, so a crash-and-restart re-sends the same tag
// (refused as a duplicate) instead of double-buying. Positions are also
// checked before ordering: a contract already at its tranche target is
// skipped, which makes the whole pass idempotent.
//
// Env:
//   CT_API_KEY         predicted.gg API key (required unless DRY_RUN=1/--plan)
//   RACE_COMMIT8       first 8 hex chars of the submitted commit SHA
//   PREDICTED_API_URL  API base, default https://api.predicted.gg
//   DRY_RUN=1          log would-be orders, place none (prices still fetched)
//   ONCE=1             single pass, then exit (default: poll loop)
//   FLATTEN=1          sell every basket position now, then exit
//   POLL_SECONDS       poll interval, default 900, clamped 60-3600
//   ORDER_SPACING_MS   pause between orders, default 1500

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const ASSET_CLASS = 'prediction';
export const START_EQUITY = 100000;
export const EQUITY_FLOOR_FRAC = 0.985; // abort buys below 98.5% of start
export const EXPOSURE_CAP_FRAC = 0.25; // abort buys at/above 25% invested
export const TRANCHE_A_FRAC = 0.6; // 60% of target before the tranche-B date
export const TRANCHE_B_AT = Date.parse('2026-12-29T00:00:00Z');
export const BUY_CUTOFF = Date.parse('2027-01-01T00:00:00Z'); // no new buys after
export const FLATTEN_AT = Date.parse('2027-01-02T12:00:00Z'); // lock in leftovers
export const SALVAGE_BELOW = 0.5; // side price under this: event turned, salvage
export const MAX_SPREAD = 0.03;
const COMMIT8_RE = /^[0-9a-f]{8}$/i;

// Basket built 2026-12-27 from GET /v1/instruments?asset_class=prediction
// (106 open contracts) priced via Polymarket gamma. `observed` is the side
// price that day; [minPrice, maxPrice] is the band the bot may buy inside.
// Core contracts (0.92-0.98) carry the return; satellites (0.99+) add fills
// and diversification for a few basis points each. Correlated clusters are
// capped: Cuba 2.0% total, Iran ceasefire 2.4%, BTC range 2.8%.
export const BASKET = [
  { symbol: 'ISRAEL_X_IRAN_CEASEFIRE_CONTINUES_THROUG_839407D2_YES.POLYMARKET', question: 'Israel x Iran ceasefire continues through December 28?', side: 'yes', frac: 0.016, observed: 0.975, minPrice: 0.9, maxPrice: 0.988, cluster: 'iran' },
  { symbol: 'CUBAN_REGIME_FALLS_IN_2026_NO.POLYMARKET', question: 'Cuban regime falls by December 31, 2026?', side: 'no', frac: 0.012, observed: 0.9715, minPrice: 0.9, maxPrice: 0.988, cluster: 'cuba' },
  { symbol: 'WILL_BITCOIN_DIP_TO_40000_BY_DECEMBER_31_5AFB6E1A_NO.POLYMARKET', question: 'Will Bitcoin dip to $40,000 by December 31, 2026?', side: 'no', frac: 0.016, observed: 0.967, minPrice: 0.9, maxPrice: 0.988, cluster: 'btc' },
  { symbol: 'WILL_BITCOIN_REACH_60K_IN_DECEMBER_2026_NO.POLYMARKET', question: 'Will Bitcoin reach $60,000 in December?', side: 'no', frac: 0.012, observed: 0.9825, minPrice: 0.92, maxPrice: 0.992, cluster: 'btc' },
  { symbol: 'WILL_OPENAI_HAVE_THE_BEST_AI_MODEL_AT_TH_E286135C_YES.POLYMARKET', question: 'Will OpenAI have the best AI model at the end of December 2026?', side: 'yes', frac: 0.01, observed: 0.9175, minPrice: 0.85, maxPrice: 0.97, cluster: 'ai' },
  { symbol: 'WILL_THE_US_INVADE_CUBA_IN_2026_NO.POLYMARKET', question: 'Will the U.S. invade Cuba in 2026?', side: 'no', frac: 0.008, observed: 0.942, minPrice: 0.88, maxPrice: 0.985, cluster: 'cuba' },
  { symbol: 'ISRAEL_X_IRAN_CEASEFIRE_CONTINUES_THROUG_4D0D0E11_YES.POLYMARKET', question: 'Israel x Iran ceasefire continues through December 31?', side: 'yes', frac: 0.008, observed: 0.925, minPrice: 0.86, maxPrice: 0.975, cluster: 'iran' },
  { symbol: 'RUSSIA_X_UKRAINE_CEASEFIRE_BY_DECEMBER_31_2026_NO.POLYMARKET', question: 'Russia x Ukraine ceasefire by December 31, 2026?', side: 'no', frac: 0.014, observed: 0.9915, minPrice: 0.97, maxPrice: 0.9975, cluster: 'satellite' },
  { symbol: 'PETE_HEGSETH_OUT_AS_SECRETARY_OF_DEFENSE_729EE4F1_NO.POLYMARKET', question: 'Pete Hegseth out as Secretary of Defense by December 31?', side: 'no', frac: 0.012, observed: 0.9915, minPrice: 0.97, maxPrice: 0.9975, cluster: 'satellite' },
  { symbol: 'PUTIN_OUT_BEFORE_2027_346_NO.POLYMARKET', question: 'Putin out as President of Russia by December 31, 2026?', side: 'no', frac: 0.012, observed: 0.9945, minPrice: 0.97, maxPrice: 0.998, cluster: 'satellite' },
  { symbol: 'CLARITY_ACT_SIGNED_INTO_LAW_IN_2026_NO.POLYMARKET', question: 'Clarity Act (H.R.3633) signed into law in 2026?', side: 'no', frac: 0.012, observed: 0.9955, minPrice: 0.97, maxPrice: 0.998, cluster: 'satellite' },
  { symbol: 'JENSEN_HUANG_ANNOUNCED_RESIGNATION_OR_REM_0557755C_NO.POLYMARKET', question: 'Jensen Huang announced resignation or removal again by December 31, 2026?', side: 'no', frac: 0.012, observed: 0.9955, minPrice: 0.97, maxPrice: 0.998, cluster: 'satellite' },
  { symbol: 'WILL_THE_US_INVADE_IRAN_BEFORE_2027_NO.POLYMARKET', question: 'Will the U.S. invade Iran before 2027?', side: 'no', frac: 0.01, observed: 0.9955, minPrice: 0.97, maxPrice: 0.998, cluster: 'iran' },
  { symbol: 'TRUMP_OUT_AS_PRESIDENT_BEFORE_2027_NO.POLYMARKET', question: 'Trump out as President before 2027?', side: 'no', frac: 0.012, observed: 0.9975, minPrice: 0.98, maxPrice: 0.999, cluster: 'satellite' },
  { symbol: 'XI_JINPING_OUT_BEFORE_2027_NO.POLYMARKET', question: 'Xi Jinping out before 2027?', side: 'no', frac: 0.01, observed: 0.9985, minPrice: 0.98, maxPrice: 0.999, cluster: 'satellite' },
  { symbol: 'WILL_JESUS_CHRIST_RETURN_BEFORE_2027_NO.POLYMARKET', question: 'Will Jesus Christ return before 2027?', side: 'no', frac: 0.01, observed: 0.9985, minPrice: 0.98, maxPrice: 0.999, cluster: 'satellite' },
];

export function basketTotalFrac() {
  return BASKET.reduce((s, b) => s + b.frac, 0);
}

/** Stable order counter: tranche A 101.., B 201.., salvage 301.., flatten 401... */
export function seqFor(kind, index) {
  const base = { a: 100, b: 200, salvage: 300, flatten: 400 }[kind];
  if (base === undefined) throw new Error(`unknown order kind ${kind}`);
  return base + index + 1;
}

export function tagFor(commit8, kind, index) {
  return `mf1.${commit8}.${seqFor(kind, index)}`;
}

/**
 * Pure planning step. Inputs:
 *   equity    number
 *   positions Map symbol -> { qty, qtyText, assetClass? }
 *   prices    Map symbol -> { ask, bid, spread } for the basket side (may miss)
 *   now       ms epoch
 *   flatten   force-flatten flag
 * Returns { orders, skips, abort } where orders are ready-to-send request
 * bodies (without client_order_id; the caller stamps the tag) plus metadata.
 */
export function planOrders({ equity, positions, prices, now, flatten = false }) {
  const orders = [];
  const skips = [];
  const posOf = (symbol) => positions.get(symbol) ?? { qty: 0, qtyText: '0' };

  // Asset-class guard: an out-of-class fill fails the entry outright.
  for (const [symbol, pos] of positions) {
    if (pos.qty > 0 && pos.assetClass && pos.assetClass !== ASSET_CLASS) {
      return { orders: [], skips, abort: `non-prediction position held: ${symbol} (${pos.assetClass})` };
    }
  }

  const doFlatten = flatten || now >= FLATTEN_AT;
  const tranche = now >= TRANCHE_B_AT ? 'b' : 'a';
  const trancheFrac = tranche === 'b' ? 1 : TRANCHE_A_FRAC;

  // Current invested value, marked at side bid where known (else at 0.97).
  let invested = 0;
  for (const [symbol, pos] of positions) {
    if (pos.qty <= 0) continue;
    const p = prices.get(symbol);
    invested += pos.qty * (p?.bid ?? p?.ask ?? 0.97);
  }

  const buysAllowed =
    !doFlatten &&
    now < BUY_CUTOFF &&
    equity >= START_EQUITY * EQUITY_FLOOR_FRAC &&
    invested < equity * EXPOSURE_CAP_FRAC;

  BASKET.forEach((item, index) => {
    const pos = posOf(item.symbol);
    const price = prices.get(item.symbol);

    if (doFlatten) {
      if (pos.qty > 0) {
        orders.push({ kind: 'flatten', index, symbol: item.symbol, side: 'sell', qty: pos.qtyText, reason: 'flatten' });
      }
      return;
    }
    // Salvage: the side we hold is now more likely wrong than right.
    if (pos.qty > 0 && price && price.bid > 0 && price.bid < SALVAGE_BELOW) {
      orders.push({ kind: 'salvage', index, symbol: item.symbol, side: 'sell', qty: pos.qtyText, reason: `salvage bid=${price.bid}` });
      return;
    }
    if (!buysAllowed) {
      skips.push({ symbol: item.symbol, reason: now >= BUY_CUTOFF ? 'buy cutoff passed' : equity < START_EQUITY * EQUITY_FLOOR_FRAC ? 'equity floor' : 'exposure cap / flatten' });
      return;
    }
    if (!price || !(price.ask > 0)) {
      skips.push({ symbol: item.symbol, reason: 'no price' });
      return;
    }
    if (price.spread != null && price.spread > MAX_SPREAD) {
      skips.push({ symbol: item.symbol, reason: `spread ${price.spread} too wide` });
      return;
    }
    if (price.ask < item.minPrice || price.ask > item.maxPrice) {
      skips.push({ symbol: item.symbol, reason: `ask ${price.ask} outside band [${item.minPrice}, ${item.maxPrice}]` });
      return;
    }
    const target = equity * item.frac * trancheFrac;
    const currentValue = pos.qty * price.ask;
    const delta = target - currentValue;
    if (delta < 25) {
      skips.push({ symbol: item.symbol, reason: `already at tranche-${tranche} target` });
      return;
    }
    orders.push({
      kind: tranche,
      index,
      symbol: item.symbol,
      side: 'buy',
      notional: delta.toFixed(2),
      reason: `tranche ${tranche} ask=${price.ask} target=$${target.toFixed(0)}`,
    });
  });

  return { orders, skips, abort: null, invested, tranche };
}

export function orderBody(order, commit8) {
  const body = {
    client_order_id: tagFor(commit8, order.kind, order.index),
    symbol: order.symbol,
    asset_class: ASSET_CLASS,
    side: order.side,
    type: 'market',
    time_in_force: 'gtc',
  };
  if (order.side === 'buy') body.notional = order.notional;
  else body.qty = order.qty;
  return body;
}

// --- live plumbing (not exercised by the offline tests) ---

async function fetchJson(url, init = {}) {
  const res = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(30000),
    headers: { accept: 'application/json', 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${new URL(url).host}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

/**
 * Side ask/bid for one basket contract from Polymarket gamma public search.
 * Gamma's bestBid/bestAsk describe the YES book; the NO side mirrors it.
 */
export async function fetchSidePrice(item) {
  const url = `https://gamma-api.polymarket.com/public-search?q=${encodeURIComponent(item.question)}&limit_per_type=10`;
  const doc = await fetchJson(url);
  let market = null;
  for (const ev of doc.events ?? []) {
    for (const m of ev.markets ?? []) {
      if (m.question === item.question) market = m;
    }
  }
  if (!market || market.closed) return null;
  const outcomes = JSON.parse(market.outcomePrices ?? '[]').map(Number);
  const yesMid = outcomes[0];
  const yesBid = Number(market.bestBid);
  const yesAsk = Number(market.bestAsk);
  const haveBook = Number.isFinite(yesBid) && Number.isFinite(yesAsk) && yesAsk > 0;
  if (item.side === 'yes') {
    return {
      ask: haveBook ? yesAsk : yesMid,
      bid: haveBook ? yesBid : yesMid,
      spread: haveBook ? yesAsk - yesBid : null,
    };
  }
  const noMid = outcomes[1];
  return {
    ask: haveBook ? 1 - yesBid : noMid,
    bid: haveBook ? 1 - yesAsk : noMid,
    spread: haveBook ? yesAsk - yesBid : null,
  };
}

async function fetchAllPrices() {
  const prices = new Map();
  for (const item of BASKET) {
    try {
      const p = await fetchSidePrice(item);
      if (p && p.ask > 0 && p.ask < 1) prices.set(item.symbol, p);
      else console.warn(`[price] ${item.symbol}: no usable price (closed or missing)`);
    } catch (err) {
      console.warn(`[price] ${item.symbol}: ${err.message}`);
    }
  }
  return prices;
}

async function pass(state) {
  let equity = START_EQUITY;
  let positions = new Map();
  if (state.apiKey) {
    const [account, posList] = await Promise.all([
      fetchJson(`${state.baseUrl}/v1/account`, { headers: { authorization: `Bearer ${state.apiKey}` } }),
      fetchJson(`${state.baseUrl}/v1/positions`, { headers: { authorization: `Bearer ${state.apiKey}` } }),
    ]);
    equity = Number(account.equity ?? 0);
    if (!(equity > 0)) throw new Error('account equity unavailable');
    positions = new Map(
      (posList.items ?? []).map((p) => [
        String(p.symbol),
        { qty: Number(p.qty ?? 0), qtyText: String(p.qty ?? '0'), assetClass: p.asset_class ?? null },
      ]),
    );
  }
  const prices = await fetchAllPrices();
  const plan = planOrders({ equity, positions, prices, now: Date.now(), flatten: state.flatten });
  console.log(
    `[${new Date().toISOString()}] equity=$${equity.toFixed(2)} invested≈$${(plan.invested ?? 0).toFixed(0)} ` +
      `tranche=${plan.tranche} orders=${plan.orders.length} skips=${plan.skips.length}${plan.abort ? ` ABORT: ${plan.abort}` : ''}`,
  );
  for (const s of plan.skips) console.log(`  skip ${s.symbol}: ${s.reason}`);
  for (const order of plan.orders) {
    const body = orderBody(order, state.commit8);
    const size = body.notional ? `$${body.notional}` : `${body.qty} contracts`;
    if (state.dryRun) {
      console.log(`  DRY ${body.side} ${size} ${body.symbol} tag=${body.client_order_id} (${order.reason})`);
      continue;
    }
    try {
      const accepted = await fetchJson(`${state.baseUrl}/v1/orders`, {
        method: 'POST',
        headers: { authorization: `Bearer ${state.apiKey}` },
        body: JSON.stringify(body),
      });
      console.log(
        `  ${body.side} ${size} ${body.symbol} tag=${body.client_order_id} ` +
          `status=${accepted.order?.status ?? 'accepted'} order=${accepted.receipt?.order_id ?? accepted.order?.id ?? ''}`,
      );
    } catch (err) {
      // A duplicate tag means this exact order already landed: that is the
      // idempotency working, not an error to retry with a new tag.
      console.error(`  order refused ${body.symbol} tag=${body.client_order_id}: ${err.message}`);
    }
    await new Promise((r) => setTimeout(r, state.spacingMs));
  }
  return plan;
}

function printPlan() {
  console.log('Lantern Predict Steady — basket (observed 2026-12-27, resolves by 2027-01-01)');
  console.log(`total target ${(basketTotalFrac() * 100).toFixed(1)}% of equity, tranche A ${TRANCHE_A_FRAC * 100}% before 2026-12-29, rest after; buy cutoff 2027-01-01, flatten 2027-01-02T12:00Z`);
  let gain = 0;
  BASKET.forEach((b, i) => {
    const g = b.frac * ((1 - b.observed) / b.observed);
    gain += g;
    console.log(
      `${String(i + 1).padStart(2)} ${(b.frac * 100).toFixed(1).padStart(4)}%  ${b.side.toUpperCase()} @${b.observed} band[${b.minPrice},${b.maxPrice}] ${b.question}`,
    );
  });
  console.log(`if every contract settles in our favour at observed prices: +${(gain * 100).toFixed(3)}% of equity`);
}

async function main() {
  if (process.argv.includes('--plan')) {
    printPlan();
    return;
  }
  const dryRun = process.env.DRY_RUN === '1';
  const apiKey = process.env.CT_API_KEY?.trim() || '';
  const commit8 = (process.env.RACE_COMMIT8?.trim() || (dryRun ? '00000000' : '')).toLowerCase();
  if (!dryRun && !apiKey) throw new Error('CT_API_KEY is required (or DRY_RUN=1)');
  if (!COMMIT8_RE.test(commit8)) throw new Error('RACE_COMMIT8 must be 8 hex chars of the submitted commit');
  const state = {
    baseUrl: (process.env.PREDICTED_API_URL?.trim() || process.env.CT_API_URL?.trim() || 'https://api.predicted.gg').replace(/\/+$/, ''),
    apiKey,
    commit8,
    dryRun,
    flatten: process.env.FLATTEN === '1',
    spacingMs: Math.max(0, Number(process.env.ORDER_SPACING_MS) || 1500),
  };
  const pollSec = Math.min(3600, Math.max(60, Number(process.env.POLL_SECONDS) || 900));
  console.log(`Lantern Predict Steady starting (dryRun=${dryRun} flatten=${state.flatten} commit8=${commit8})`);
  let failures = 0;
  for (;;) {
    try {
      await pass(state);
      failures = 0;
    } catch (err) {
      failures += 1;
      console.error(`[${new Date().toISOString()}] pass failed (${failures}): ${err.message}`);
    }
    if (process.env.ONCE === '1' || state.flatten) break;
    if (Date.now() > Date.parse('2027-01-02T23:47:00Z')) {
      console.log('race deadline passed, exiting');
      break;
    }
    const wait = failures ? Math.min(300, 5 * 2 ** failures) : pollSec;
    await new Promise((r) => setTimeout(r, wait * 1000));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
