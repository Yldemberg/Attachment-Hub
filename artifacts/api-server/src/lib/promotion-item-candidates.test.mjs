import assert from "node:assert/strict";
import test from "node:test";
import {
  itemCandidateInboxEntries,
  itemCandidateKey,
  pickActivationOfferId,
} from "./promotion-item-candidates.ts";
import { resolveCandidateDealPrice } from "./promotion-suggested-price.ts";

const source = {
  itemId: "MLB1955924831",
  accountId: "acc",
  sku: "K12MeCMe",
  title: "Kit 12 Pares Meia",
  availableQuantity: 8,
};

test("adds the fee-reduction invitations that only exist on the item", () => {
  const entries = itemCandidateInboxEntries(source, [
    {
      id: "BLACK-FRIDAY",
      type: "DEAL",
      status: "candidate",
      name: "Black Friday",
      original_price: 59.9,
      price: 56.9,
      max_discounted_price: 56.9,
    },
    {
      id: "SMART-DEZ-06",
      type: "SMART",
      status: "candidate",
      offer_id: "CANDIDATE-06",
      original_price: 59.9,
      price: 0,
      seller_percentage: 15,
      start_date: "2026-12-06T00:00:00Z",
      end_date: "2026-12-13T00:00:00Z",
    },
    {
      id: "SMART-DEZ-20",
      type: "SMART",
      status: "candidate",
      offer_id: "CANDIDATE-20",
      original_price: 59.9,
      price: 0,
      seller_percentage: 15,
      start_date: "2026-12-20T00:00:00Z",
      end_date: "2026-12-27T00:00:00Z",
    },
    {
      id: "LIGHTNING",
      type: "LIGHTNING",
      status: "pending",
      original_price: 59.9,
      price: 50.92,
    },
  ], resolveCandidateDealPrice);

  assert.deepEqual(
    entries.map((entry) => itemCandidateKey(entry)),
    [
      "MLB1955924831:DEAL:BLACK-FRIDAY",
      "MLB1955924831:SMART:SMART-DEZ-06",
      "MLB1955924831:SMART:SMART-DEZ-20",
    ],
  );
  assert.equal(entries[1]?.promotionName, "Com redução de tarifas");
  assert.equal(entries[1]?.suggestedDiscountedPrice, 50.91);
  assert.equal(entries[1]?.offerId, "CANDIDATE-06");
  assert.equal(entries[2]?.offerId, "CANDIDATE-20");
});

test("hides an ML candidate when the listing has no stock", () => {
  const entries = itemCandidateInboxEntries(
    { ...source, availableQuantity: 0 },
    [
      {
        id: "DEAL-OPEN",
        type: "DEAL",
        status: "candidate",
        original_price: 59.9,
        suggested_discounted_price: 52.9,
      },
    ],
    resolveCandidateDealPrice,
  );

  assert.equal(entries.length, 0);
});

test("keeps an ML candidate when local stock has not synced", () => {
  const entries = itemCandidateInboxEntries(
    { ...source, availableQuantity: null },
    [
      {
        id: "DEAL-OPEN",
        type: "DEAL",
        status: "candidate",
        original_price: 59.9,
        suggested_discounted_price: 52.9,
      },
    ],
    resolveCandidateDealPrice,
  );

  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.availableQuantity, null);
});

test("uses the invitation id of this campaign, not the active offer of another", () => {
  assert.equal(
    pickActivationOfferId(
      [
        {
          id: "PRICE-DISCOUNT",
          type: "PRICE_DISCOUNT",
          status: "started",
          offer_id: "OFFER-MLB1955924831-1",
        },
        {
          id: "SMART-DEZ-06",
          type: "SMART",
          status: "candidate",
          offer_id: "CANDIDATE-MLB1955924831-6",
        },
      ],
      "SMART-DEZ-06",
      "SMART",
    ),
    "CANDIDATE-MLB1955924831-6",
  );
});
