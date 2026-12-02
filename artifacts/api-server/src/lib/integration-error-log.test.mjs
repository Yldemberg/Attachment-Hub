import assert from "node:assert/strict";
import test from "node:test";
import {
  areaFromCall,
  parseMlError,
  redactSensitive,
  resourceIdFromPath,
  snapshotItemPromotions,
} from "./integration-error-log-pure.ts";

test("redact strips tokens from objects and query strings", () => {
  const clean = redactSensitive({
    promotion_id: "C-MLB",
    access_token: "APP_USR-secret",
    nested: { refreshToken: "refresh-secret", price: 75.9 },
  });

  assert.equal(clean.promotion_id, "C-MLB");
  assert.equal(clean.access_token, "[redacted]");
  assert.equal(clean.nested.refreshToken, "[redacted]");
  assert.equal(clean.nested.price, 75.9);
  assert.equal(
    redactSensitive("Bearer APP_USR-abc access_token=APP_USR-abc"),
    "Bearer [redacted] access_token=[redacted]",
  );
  assert.equal(
    redactSensitive('{"message":"no candidates","access_token":"APP_USR-secret"}'),
    '{"message":"no candidates","access_token":"[redacted]"}',
  );
});

test("parseMlError keeps the raw Mercado Livre body", () => {
  const parsed = parseMlError(
    new Error('ML API 400: {"message":"No candidates found for item"}'),
  );
  assert.equal(parsed.httpStatus, 400);
  assert.equal(parsed.responseBody, '{"message":"No candidates found for item"}');
});

test("areaFromCall separates stock, question, order and other calls", () => {
  assert.equal(areaFromCall("/questions/99"), "pergunta");
  assert.equal(areaFromCall("/answers"), "pergunta");
  assert.equal(areaFromCall("/orders/100"), "pedido");
  assert.equal(areaFromCall("/user-products/MLBU1/stock"), "estoque");
  assert.equal(areaFromCall("/items/MLB1", '{"available_quantity":4}'), "estoque");
  assert.equal(areaFromCall("/items/MLB1"), "anuncio");
  assert.equal(areaFromCall("/seller-promotions/items/MLB1"), "promocao");
  assert.equal(areaFromCall("/inventories/fulfillment"), "full");
  assert.equal(areaFromCall("/sites/MLB"), "outro");
  assert.equal(resourceIdFromPath("/orders/MLB5481306293"), "MLB5481306293");
});

test("snapshotItemPromotions keeps id, type, status, name and dates", () => {
  const rows = snapshotItemPromotions([
    {
      id: "P-MLB1",
      type: "PRICE_DISCOUNT",
      status: "started",
      name: "Desconto individual",
      start_date: "2026-11-25T03:00:00Z",
      finish_date: "2026-12-09T02:59:00Z",
      price: 39.9,
      original_price: 79.9,
      offer_id: "OFFER-1",
    },
  ]);

  assert.deepEqual(rows, [
    {
      id: "P-MLB1",
      type: "PRICE_DISCOUNT",
      status: "started",
      name: "Desconto individual",
      startDate: "2026-11-25T03:00:00Z",
      endDate: "2026-12-09T02:59:00Z",
      price: 39.9,
      originalPrice: 79.9,
    },
  ]);
});
