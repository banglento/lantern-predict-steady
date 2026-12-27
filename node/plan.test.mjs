// Offline tests for the Lantern Predict Steady planning logic.
// Run: node --test node/plan.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BASKET,
  basketTotalFrac,
  planOrders,
  orderBody,
  tagFor,
  seqFor,
} from './bot.mjs';

const DAY_A = Date.parse('2026-12-27T12:00:00Z'); // tranche A
const DAY_B = Date.parse('2026-12-30T12:00:00Z'); // tranche B
const EQUITY = 100000;

function pricesAtObserved() {
  return new Map(BASKET.map((b) => [b.symbol, { ask: b.observed, bid: b.observed - 0.001, spread: 0.001 }]));
}
const empty = () => new Map();

test('basket: 16 contracts, total target 18.6% of equity, each <= 1.6%', () => {
  assert.equal(BASKET.length, 16);
  assert.ok(Math.abs(basketTotalFrac() - 0.186) < 1e-9);
  for (const b of BASKET) {
    assert.ok(b.frac <= 0.016, b.symbol);
    assert.ok(b.symbol.endsWith('.POLYMARKET'), b.symbol);
    assert.ok(b.observed >= b.minPrice && b.observed <= b.maxPrice, b.symbol);
  }
  assert.equal(new Set(BASKET.map((b) => b.symbol)).size, 16);
});

test('tags are stable, unique per kind+index, and match mf1.<commit8>.<n>', () => {
  const tags = new Set();
  for (const kind of ['a', 'b', 'salvage', 'flatten']) {
    BASKET.forEach((_, i) => {
      const tag = tagFor('abcd1234', kind, i);
      assert.match(tag, /^mf1\.abcd1234\.\d+$/);
      tags.add(tag);
    });
  }
  assert.equal(tags.size, 64);
  assert.equal(seqFor('a', 0), 101);
  assert.equal(seqFor('b', 15), 216);
});

test('tranche A buys 60% of each target: 16 orders, ~$11,160 total', () => {
  const plan = planOrders({ equity: EQUITY, positions: empty(), prices: pricesAtObserved(), now: DAY_A });
  assert.equal(plan.abort, null);
  assert.equal(plan.orders.length, 16);
  const total = plan.orders.reduce((s, o) => s + Number(o.notional), 0);
  assert.ok(Math.abs(total - 11160) < 1, `total ${total}`);
  for (const o of plan.orders) {
    assert.equal(o.side, 'buy');
    assert.equal(o.kind, 'a');
    const body = orderBody(o, 'abcd1234');
    assert.equal(body.asset_class, 'prediction');
    assert.equal(body.type, 'market');
    assert.equal(body.time_in_force, 'gtc');
    assert.ok(body.notional);
  }
});

test('tranche B tops up to the full target and is idempotent at target', () => {
  // Positions worth exactly the tranche-A amount at observed prices.
  const positions = new Map(
    BASKET.map((b) => {
      const qty = (EQUITY * b.frac * 0.6) / b.observed;
      return [b.symbol, { qty, qtyText: qty.toFixed(2), assetClass: 'prediction' }];
    }),
  );
  const planB = planOrders({ equity: EQUITY, positions, prices: pricesAtObserved(), now: DAY_B });
  assert.equal(planB.orders.length, 16);
  assert.ok(planB.orders.every((o) => o.kind === 'b'));
  const totalB = planB.orders.reduce((s, o) => s + Number(o.notional), 0);
  assert.ok(Math.abs(totalB - 7440) < 2, `totalB ${totalB}`);

  // At full target, a re-run places nothing (crash/restart safety).
  const full = new Map(
    BASKET.map((b) => {
      const qty = (EQUITY * b.frac) / b.observed;
      return [b.symbol, { qty, qtyText: qty.toFixed(2), assetClass: 'prediction' }];
    }),
  );
  const rerun = planOrders({ equity: EQUITY, positions: full, prices: pricesAtObserved(), now: DAY_B });
  assert.equal(rerun.orders.length, 0);
  assert.equal(rerun.skips.length, 16);
});

test('price band guard: collapsed or over-converged prices are skipped', () => {
  const prices = pricesAtObserved();
  prices.set(BASKET[0].symbol, { ask: 0.7, bid: 0.69, spread: 0.01 }); // news broke
  prices.set(BASKET[1].symbol, { ask: 0.995, bid: 0.994, spread: 0.001 }); // above band
  prices.set(BASKET[2].symbol, { ask: 0.96, bid: 0.9, spread: 0.06 }); // spread too wide
  prices.delete(BASKET[3].symbol); // no price
  const plan = planOrders({ equity: EQUITY, positions: empty(), prices, now: DAY_A });
  assert.equal(plan.orders.length, 12);
  assert.equal(plan.skips.length, 4);
});

test('equity floor and buy cutoff stop all buys', () => {
  const low = planOrders({ equity: 98000, positions: empty(), prices: pricesAtObserved(), now: DAY_A });
  assert.equal(low.orders.length, 0);
  const late = planOrders({
    equity: EQUITY,
    positions: empty(),
    prices: pricesAtObserved(),
    now: Date.parse('2027-01-01T06:00:00Z'),
  });
  assert.equal(late.orders.length, 0);
});

test('non-prediction position aborts the whole pass', () => {
  const positions = new Map([['BTC-USD', { qty: 0.5, qtyText: '0.5', assetClass: 'crypto' }]]);
  const plan = planOrders({ equity: EQUITY, positions, prices: pricesAtObserved(), now: DAY_A });
  assert.match(plan.abort, /non-prediction/);
  assert.equal(plan.orders.length, 0);
});

test('salvage sells a held contract whose bid collapsed below 0.5', () => {
  const positions = new Map([[BASKET[0].symbol, { qty: 1000, qtyText: '1000', assetClass: 'prediction' }]]);
  const prices = pricesAtObserved();
  prices.set(BASKET[0].symbol, { ask: 0.42, bid: 0.4, spread: 0.02 });
  const plan = planOrders({ equity: EQUITY, positions, prices, now: DAY_B });
  const salvage = plan.orders.find((o) => o.kind === 'salvage');
  assert.ok(salvage);
  assert.equal(salvage.side, 'sell');
  assert.equal(salvage.qty, '1000');
  assert.equal(orderBody(salvage, 'abcd1234').client_order_id, 'mf1.abcd1234.301');
});

test('flatten sells every held basket position, by exact qty', () => {
  const positions = new Map(
    BASKET.slice(0, 3).map((b) => [b.symbol, { qty: 500, qtyText: '500', assetClass: 'prediction' }]),
  );
  const plan = planOrders({ equity: EQUITY, positions, prices: pricesAtObserved(), now: DAY_B, flatten: true });
  assert.equal(plan.orders.length, 3);
  assert.ok(plan.orders.every((o) => o.kind === 'flatten' && o.side === 'sell' && o.qty === '500'));
  // Auto-flatten after 2027-01-02T12:00Z even without the flag.
  const auto = planOrders({
    equity: EQUITY,
    positions,
    prices: pricesAtObserved(),
    now: Date.parse('2027-01-02T13:00:00Z'),
  });
  assert.equal(auto.orders.length, 3);
  assert.ok(auto.orders.every((o) => o.kind === 'flatten'));
});
