import assert from "node:assert/strict";
import test from "node:test";
import {
  aggregateMarketplaceHealthRows,
  fillMarketplaceHealthDailySeries,
} from "./marketplace-health-metrics.ts";

test("sums orders and units once and calculates average order value", () => {
  const result = aggregateMarketplaceHealthRows([
    { accountId: "store-a", date: "2026-11-10", gmv: 100, orders: 1, units: 2 },
    { accountId: "store-a", date: "2026-11-10", gmv: 50, orders: 1, units: 1 },
    { accountId: "store-b", date: "2026-11-11", gmv: 25.5, orders: 1, units: 3 },
  ]);

  assert.deepEqual(result.metrics, {
    gmv: 175.5,
    orders: 3,
    units: 6,
    averageOrderValue: 58.5,
  });
  assert.equal(result.byAccount.get("store-a")?.orders, 2);
  assert.equal(result.byAccount.get("store-b")?.units, 3);
});

test("fills days without sales with zero values", () => {
  const result = aggregateMarketplaceHealthRows([
    { accountId: "store-a", date: "2026-11-10", gmv: 49.9, orders: 1, units: 2 },
  ]);

  assert.deepEqual(fillMarketplaceHealthDailySeries("2026-11-10", "2026-11-12", result.byDate), [
    { date: "2026-11-10", gmv: 49.9, orders: 1, units: 2 },
    { date: "2026-11-11", gmv: 0, orders: 0, units: 0 },
    { date: "2026-11-12", gmv: 0, orders: 0, units: 0 },
  ]);
});

test("returns zero average order value when there are no orders", () => {
  assert.deepEqual(aggregateMarketplaceHealthRows([]).metrics, {
    gmv: 0,
    orders: 0,
    units: 0,
    averageOrderValue: 0,
  });
});
