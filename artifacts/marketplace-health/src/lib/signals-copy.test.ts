import assert from "node:assert/strict";
import test from "node:test";
import {
  budgetLabel,
  claimAlert,
  reputationSentence,
  shipmentAlert,
  strategyLabel,
  type ReputationCopy,
} from "./signals-copy.ts";

const base: ReputationCopy = {
  accountName: "Vila",
  available: true,
  reputationPresent: true,
  medal: null,
  medalKnown: true,
  levelId: "5_green",
  levelKnown: true,
  realLevel: "red",
  realLevelKnown: true,
  protectionEndDate: "2019-12-27T03:00:00.000Z",
  protectionKnown: true,
  claims: { period: "60 days", rate: 0, value: 0, excluded: { realRate: 0.0912, realValue: 24 } },
  cancellations: { period: "60 days", rate: 0, value: 0, excluded: null },
  delayedHandlingTime: null,
};

test("reputação zero não esconde o valor real excluído da proteção", () => {
  const text = reputationSentence(base);
  assert.match(text, /sem medalha/);
  assert.match(text, /termômetro verde/);
  assert.match(text, /Reclamações 0,00%/);
  assert.match(text, /Fora da proteção: 9,12% \(24\)/);
  assert.match(text, /Atrasos de manuseio indisponível/);
  assert.match(text, /Nível real: vermelho/);
});

test("falha de leitura não vira medalha nem zero", () => {
  assert.match(reputationSentence({ ...base, available: false }).replace("Vila: ", ""), /reputação indisponível/);
  assert.match(reputationSentence({ ...base, available: true, reputationPresent: false }), /não devolveu seller_reputation/);
});

test("razão de anúncio e orçamento ausente não viram zero", () => {
  assert.equal(strategyLabel(null), "Estratégia indisponível");
  assert.equal(strategyLabel("VISIBILITY"), "Visibilidade");
  assert.equal(budgetLabel(0, false), "R$\u00a00,00");
  assert.equal(budgetLabel(null, true), "Orçamento automático");
  assert.equal(budgetLabel(null, null), "Orçamento indisponível");
});

test("alerta de envio e reclamação zero não inventam fila", () => {
  assert.equal(shipmentAlert({
    truncated: false,
    pendingExact: true,
    consulted: 0,
    pendingNonFull: 0,
    skippedUnknownLogistic: 0,
    rows: [],
  }), null);
  assert.match(shipmentAlert({
    unavailableReason: "full",
    truncated: false,
    pendingExact: true,
    consulted: 0,
    pendingNonFull: 0,
    skippedUnknownLogistic: 0,
    rows: [],
  }) ?? "", /não se aplica/);
  assert.equal(claimAlert({
    available: true,
    countComplete: true,
    returnsTruncated: false,
    openCount: 0,
    accountsFailed: 0,
    rows: [],
  }), null);
  assert.match(claimAlert({
    available: false,
    countComplete: false,
    returnsTruncated: false,
    openCount: null,
    accountsFailed: 1,
    rows: [],
  }) ?? "", /indisponíveis/);
});
