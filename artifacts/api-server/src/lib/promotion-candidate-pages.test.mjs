import assert from "node:assert/strict";
import test from "node:test";
import { collectPromotionItemPages } from "./promotion-item-pages.ts";
import { pickNonLightningCandidatePrice } from "./promotion-suggested-price.ts";

test("includes a candidate that only shows up on the second page", () => {
  const firstPage = Array.from({ length: 50 }, (_, index) => ({ id: `MLB${index}` }));
  const items = collectPromotionItemPages([
    { results: firstPage, searchAfter: "page-2" },
    { results: [{ id: "MLB1955924831" }], searchAfter: null },
  ]);

  assert.equal(items.length, 51);
  assert.equal(items.at(-1)?.id, "MLB1955924831");
});

test("resolves the SMART candidate price from the seller percentage", () => {
  assert.equal(
    pickNonLightningCandidatePrice({
      status: "candidate",
      price: 0,
      original_price: 59.9,
      seller_percentage: 15,
    }),
    50.91,
  );
});
