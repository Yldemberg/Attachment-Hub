import assert from "node:assert/strict";
import test from "node:test";
import {
  blockingPriceDiscounts,
  buildPromotionOptInPayload,
  overlappingPromotionMessage,
  PROMOTION_TYPES_REQUIRING_OFFER_ID,
} from "./promotion-opt-in.ts";

const labels = {
  PRICE_DISCOUNT: "Desconto individual",
  DEAL: "Campanha tradicional",
  SELLER_CAMPAIGN: "Campanha própria",
};

test("seller campaign opt-in omits an offer id from another promotion", () => {
  const payload = buildPromotionOptInPayload({
    promotionId: "C-MLB-BLACK",
    promotionType: "SELLER_CAMPAIGN",
    dealPrice: 75.9,
    offerId: "OFFER-MLB5481306293-1",
    needsPrice: true,
  });

  assert.equal(payload.promotion_id, "C-MLB-BLACK");
  assert.equal(payload.promotion_type, "SELLER_CAMPAIGN");
  assert.equal(payload.deal_price, 75.9);
  assert.equal("offer_id" in payload, false);
  assert.equal(PROMOTION_TYPES_REQUIRING_OFFER_ID.has("SELLER_CAMPAIGN"), false);
  assert.equal(PROMOTION_TYPES_REQUIRING_OFFER_ID.has("DEAL"), false);
});

test("traditional campaign opt-in also omits offer id", () => {
  const payload = buildPromotionOptInPayload({
    promotionId: "P-MLB1",
    promotionType: "DEAL",
    dealPrice: 75.9,
    offerId: "CANDIDATE-MLB5481306293-9",
    needsPrice: true,
  });
  assert.equal("offer_id" in payload, false);
  assert.equal(payload.deal_price, 75.9);
});

test("smart opt-in keeps the candidate offer id and skips the price", () => {
  const payload = buildPromotionOptInPayload({
    promotionId: "P-MLB-SMART",
    promotionType: "SMART",
    dealPrice: 38.7,
    offerId: "CANDIDATE-MLB5481306293-6",
    needsPrice: false,
  });
  assert.equal(payload.offer_id, "CANDIDATE-MLB5481306293-6");
  assert.equal("deal_price" in payload, false);
});

test("names the active discount that covers the campaign", () => {
  const message = overlappingPromotionMessage({
    campaignId: "C-MLB-BLACK",
    campaignType: "SELLER_CAMPAIGN",
    campaignStart: "2026-11-27T00:00:00-03:00",
    campaignEnd: "2026-12-04T23:59:59-03:00",
    typeLabels: labels,
    offers: [
      {
        id: "PRICE-DISCOUNT",
        type: "PRICE_DISCOUNT",
        status: "started",
        startDate: "2026-11-25T00:00:00-03:00",
        endDate: "2026-12-08T23:59:00-03:00",
      },
      {
        id: "LIQUIDA",
        type: "DEAL",
        status: "pending",
        name: "LIQUIDA 12.12",
        startDate: "2026-12-03T00:00:00-03:00",
        endDate: "2026-12-13T23:59:00-03:00",
      },
    ],
  });

  assert.match(message ?? "", /oferta Desconto individual, ativa de 25 de nov\. a 8 de dez\./);
  assert.match(message ?? "", /não aceita a entrada/);
  assert.doesNotMatch(message ?? "", /LIQUIDA/);
});

test("keeps the generic candidate message when nothing overlaps", () => {
  const message = overlappingPromotionMessage({
    campaignId: "C-MLB-BLACK",
    campaignType: "SELLER_CAMPAIGN",
    campaignStart: "2026-11-27T00:00:00-03:00",
    campaignEnd: "2026-12-04T23:59:59-03:00",
    typeLabels: labels,
    offers: [
      {
        id: "LATER",
        type: "DEAL",
        status: "pending",
        name: "Janeiro",
        startDate: "2027-01-02T00:00:00-03:00",
        endDate: "2027-01-10T23:59:00-03:00",
      },
    ],
  });
  assert.equal(message, null);
});

test("only the active individual discount that covers the campaign can be replaced", () => {
  const blocking = blockingPriceDiscounts({
    campaignStart: "2026-11-27T00:00:00-03:00",
    campaignEnd: "2026-12-04T23:59:59-03:00",
    offers: [
      {
        id: null,
        type: "PRICE_DISCOUNT",
        status: "started",
        price: 39.9,
        startDate: "2026-11-25T00:00:00-03:00",
        endDate: "2026-12-08T23:59:00-03:00",
      },
      {
        id: "P-MLB18377236",
        type: "DEAL",
        status: "pending",
        name: "12.12",
        price: 75.9,
        startDate: "2026-12-03T00:00:00-03:00",
        endDate: "2026-12-13T00:00:00-03:00",
      },
    ],
  });

  assert.equal(blocking.length, 1);
  assert.equal(blocking[0]?.type, "PRICE_DISCOUNT");
  assert.equal(blocking[0]?.price, 39.9);
});
