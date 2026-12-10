import assert from "node:assert/strict";
import test from "node:test";
import {
  claimRowsFromSearch,
  clipAdsMetricsRange,
  parseSellerReputation,
  parseSlaBody,
  parseVisitsPayload,
  resolveOfficialPercent,
  returnLookupPlan,
  sellerDeadline,
  shipmentLogisticKind,
  shipmentMatchesLogisticFilter,
  visitsQuery,
} from "./marketplace-health-ml.ts";

const protectedSeller = {
  seller_reputation: {
    level_id: "5_green",
    power_seller_status: null,
    real_level: "red",
    protection_end_date: "2019-12-27T00:00:00.000-04:00",
    metrics: {
      claims: {
        period: "60 days",
        rate: 0,
        value: 0,
        excluded: { real_value: 24, real_rate: 0.0912 },
      },
      cancellations: { period: "60 days", rate: 0.01, value: 2 },
      delayed_handling_time: { period: "60 days", rate: 0, value: 0 },
    },
  },
};

test("reputação distingue medalha nula, proteção e métrica ausente", () => {
  const parsed = parseSellerReputation(protectedSeller);
  assert.equal(parsed?.medalKnown, true);
  assert.equal(parsed?.medal, null);
  assert.equal(parsed?.levelId, "5_green");
  assert.equal(parsed?.realLevel, "red");
  assert.equal(parsed?.protectionKnown, true);
  assert.equal(parsed?.claims?.rate, 0);
  assert.equal(parsed?.claims?.value, 0);
  assert.equal(parsed?.claims?.excluded?.realRate, 0.0912);
  assert.equal(parsed?.claims?.excluded?.realValue, 24);
  assert.equal(parsed?.cancellations?.excluded, null);
  assert.equal(parsed?.delayedHandlingTime?.rate, 0);
});

test("usuário sem seller_reputation não vira reputação zerada", () => {
  assert.equal(parseSellerReputation({ id: 10, nickname: "loja" }), null);
  const partial = parseSellerReputation({ seller_reputation: { metrics: {} } });
  assert.equal(partial?.medalKnown, false);
  assert.equal(partial?.levelKnown, false);
  assert.equal(partial?.claims, null);
  assert.equal(partial?.protectionKnown, false);
});

test("SLA e logística Full ficam de fora", () => {
  assert.deepEqual(parseSlaBody({
    status: "delayed",
    expected_date: "2024-05-22T23:59:59-03:00",
    service: "xd_same_day",
  }), {
    status: "delayed",
    expectedDate: "2024-05-22T23:59:59-03:00",
    service: "xd_same_day",
  });
  assert.equal(parseSlaBody({}).status, null);
  assert.equal(shipmentLogisticKind([{ sale_logistic_type: "fulfillment" }]), "full");
  assert.equal(shipmentLogisticKind([{ logistic_type: "drop_off" }]), "other");
  assert.equal(shipmentLogisticKind([{ sale_logistic_type: null }]), "unknown");
  assert.equal(shipmentMatchesLogisticFilter("full", "all"), false);
  assert.equal(shipmentMatchesLogisticFilter("unknown", "all"), false);
  assert.equal(shipmentMatchesLogisticFilter("flex", "flex"), true);
  assert.equal(shipmentMatchesLogisticFilter("other", "full"), false);
});

test("prazo da reclamação é o do vendedor, e devolução segue o tipo", () => {
  const claim = {
    id: 99,
    type: "mediations",
    players: [
      {
        role: "complainant",
        type: "buyer",
        available_actions: [{ action: "refund", due_date: "2024-01-01T00:00:00.000-03:00" }],
      },
      {
        role: "respondent",
        type: "seller",
        available_actions: [
          { action: "send_message_to_complainant", due_date: "2024-02-02T12:00:00.000-03:00" },
          { action: "allow_return", due_date: null },
        ],
      },
    ],
    related_entities: ["return"],
  };
  assert.deepEqual(sellerDeadline(claim), {
    dueDate: "2024-02-02T12:00:00.000-03:00",
    dueDateKnown: true,
  });
  assert.equal(returnLookupPlan(claim), "fetch");
  assert.equal(returnLookupPlan({ type: "mediations", related_entities: [] }), "absent");
  assert.equal(returnLookupPlan({ type: "return" }), "fetch");
  assert.deepEqual(sellerDeadline({ players: [{ type: "seller" }] }), {
    dueDate: null,
    dueDateKnown: false,
  });
});

test("busca de reclamações vazia é zero e payload irreconhecível não é", () => {
  assert.deepEqual(claimRowsFromSearch({ paging: { total: 0 }, data: [] }), {
    rows: [],
    total: 0,
    recognized: true,
  });
  assert.equal(claimRowsFromSearch({ error: "no" }).recognized, false);
});

test("visitas não transformam ausência em zero e cortam em 150 dias", () => {
  assert.deepEqual(parseVisitsPayload({ total_visits: 0, date_from: "2026-11-01T00:00:00Z", date_to: "2026-12-01" }), {
    total: 0,
    dateFrom: "2026-11-01",
    dateTo: "2026-12-01",
  });
  assert.equal(parseVisitsPayload({ visits_detail: [] }).total, null);
  assert.equal(parseVisitsPayload({ visits_detail: [{ quantity: 2 }, { quantity: 3 }] }).total, 5);
  assert.deepEqual(visitsQuery("2026-01-01", "2026-12-10"), { last: 150, ending: "2026-12-10", capped: true });
  assert.deepEqual(visitsQuery("2026-12-01", "2026-12-10"), { last: 10, ending: "2026-12-10", capped: false });
});

test("ACOS oficial escolhe a escala da própria resposta", () => {
  assert.equal(resolveOfficialPercent(12.5, 0.125), 12.5);
  assert.equal(resolveOfficialPercent(0.125, 0.125), 12.5);
  assert.equal(resolveOfficialPercent(0, 0.2), 0);
  assert.equal(resolveOfficialPercent(null, 0.2), 20);
  assert.equal(resolveOfficialPercent(null, null), null);
  assert.equal(resolveOfficialPercent(0.01, null), 0.01);
});

test("Product Ads acima de 90 dias consulta só os últimos 90 e o período anterior acompanha", () => {
  const clipped = clipAdsMetricsRange("2026-01-01", "2026-12-10");
  assert.equal(clipped.requestedDateFrom, "2026-01-01");
  assert.equal(clipped.requestedDateTo, "2026-12-10");
  assert.equal(clipped.dateTo, "2026-12-10");
  assert.equal(clipped.dateFrom, "2026-09-12");
  assert.equal(clipped.dateRangeClipped, true);
  assert.equal(clipped.previousDateTo, "2026-09-11");
  assert.equal(clipped.previousDateFrom, "2026-06-14");
  const month = clipAdsMetricsRange("2026-12-01", "2026-12-10");
  assert.equal(month.dateRangeClipped, false);
  assert.equal(month.dateFrom, "2026-12-01");
  assert.equal(month.previousDateTo, "2026-11-30");
  assert.equal(month.previousDateFrom, "2026-11-21");
});
