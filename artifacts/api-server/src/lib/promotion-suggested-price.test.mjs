import assert from "node:assert/strict";
import test from "node:test";
import {
  ML_MINIMUM_DISCOUNT_MESSAGE,
  pickLightningSuggestedPrice,
  pickPercentDerivedPrice,
  resolveCandidateDealPrice,
  traditionalCampaignDiscountMessage,
} from "./promotion-suggested-price.ts";

test("keeps the documented suggested price when it already discounts more than 5%", () => {
  assert.equal(
    pickLightningSuggestedPrice({
      price: 23.99,
      original_price: 49.94,
      max_discounted_price: 48.44,
      min_discounted_price: 15,
    }),
    23.99,
  );
});

test("ignores the 3% ceiling and uses the real suggested price", () => {
  assert.equal(
    pickLightningSuggestedPrice({
      price: 48.44,
      suggested_discounted_price: 23.99,
      original_price: 49.94,
      max_discounted_price: 48.44,
      min_discounted_price: 15,
    }),
    23.99,
  );
});

test("derives the final price from a 52% seller percentage when price is only the ceiling", () => {
  assert.equal(
    pickLightningSuggestedPrice({
      price: 48.44,
      original_price: 49.94,
      max_discounted_price: 48.44,
      seller_percentage: 52,
      min_discounted_price: 15,
    }),
    23.97,
  );
});

test("does not present a 3% ceiling as the lightning deal", () => {
  assert.equal(
    pickLightningSuggestedPrice({
      price: 48.44,
      original_price: 49.94,
      max_discounted_price: 48.44,
    }),
    null,
  );
});

test("uses the docs example suggested price instead of the ceiling", () => {
  assert.equal(
    pickLightningSuggestedPrice({
      price: 4000,
      original_price: 5000,
      max_discounted_price: 4950,
      min_discounted_price: 1500,
    }),
    4000,
  );
});

test("uses the Central proposal when the 15% price is only the ceiling", () => {
  assert.equal(
    pickLightningSuggestedPrice({
      price: 75.65,
      suggested_discounted_price: 33.99,
      original_price: 89,
      max_discounted_price: 75.65,
    }),
    33.99,
  );
});

test("does not present a 15% ceiling as the lightning deal", () => {
  assert.equal(
    pickLightningSuggestedPrice({
      price: 75.65,
      original_price: 89,
      max_discounted_price: 75.65,
    }),
    null,
  );
});

test("uses the traditional-campaign ceiling when that 5% price is the only offer", () => {
  const item = {
    status: "candidate",
    price: 75.9,
    original_price: 79.9,
    max_discounted_price: 75.9,
  };
  assert.equal(resolveCandidateDealPrice(item, "DEAL"), 75.9);
  assert.equal(resolveCandidateDealPrice(item, "SELLER_CAMPAIGN"), 75.9);
  assert.equal(resolveCandidateDealPrice(item, "LIGHTNING"), null);
  assert.equal(
    resolveCandidateDealPrice(
      { status: "candidate", original_price: 79.9, max_discounted_price: 75.9 },
      "DEAL",
    ),
    75.9,
  );
  assert.equal(
    resolveCandidateDealPrice(
      {
        status: "candidate",
        price: 0,
        original_price: 79.9,
        max_discounted_price: 75.9,
        min_discounted_price: 15.98,
        discount_percentage: 5,
      },
      "SELLER_CAMPAIGN",
    ),
    75.9,
  );
});

test("asks for a bigger discount when the traditional ceiling does not pass 5%", () => {
  const item = {
    status: "candidate",
    original_price: 79.9,
    max_discounted_price: 75.91,
  };
  assert.equal(resolveCandidateDealPrice(item, "DEAL"), null);
  assert.equal(traditionalCampaignDiscountMessage(item), ML_MINIMUM_DISCOUNT_MESSAGE);
});

test("derives the 15% fee-reduction price when the candidate price is zero", () => {
  assert.equal(
    pickPercentDerivedPrice({
      price: 0,
      original_price: 59.9,
      seller_percentage: 15,
    }),
    50.91,
  );
});
