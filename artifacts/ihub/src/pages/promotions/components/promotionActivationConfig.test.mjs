import assert from "node:assert/strict";
import test from "node:test";
import {
  calcDiscountAmount,
  calcFinalFromDiscount,
  clampDealPriceToBounds,
  resolveSuggestedDealPrice,
} from "./promotionActivationConfig.ts";

test("5% of 79.90 is 75.90, inside the Mercado Livre ceiling", () => {
  assert.equal(calcDiscountAmount(79.9, 5), 4);
  assert.equal(calcFinalFromDiscount(79.9, 5), 75.9);
  const suggested = resolveSuggestedDealPrice(
    {
      status: "candidate",
      originalPrice: 79.9,
      price: 0,
      minDiscountedPrice: 15.98,
      maxDiscountedPrice: 75.9,
      discountPercentage: 5,
      suggestedDiscountedPrice: 75.91,
    },
    "SELLER_CAMPAIGN",
  );
  assert.equal(suggested, 75.9);
  assert.equal(
    clampDealPriceToBounds(suggested ?? 0, { min: 15.98, max: 75.9 }),
    75.9,
  );
});
