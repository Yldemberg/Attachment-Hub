import assert from "node:assert/strict";
import test from "node:test";
import { buildCurveRows, classifyCoverage } from "./diagnosis.ts";

test("cobertura usa estoque Full e vendas de 30 dias", () => {
  assert.deepEqual(classifyCoverage(0, 37), { state: "critical", coverage: "0 dias", days: 0 });
  assert.deepEqual(classifyCoverage(245, 69).state, "safe");
  assert.equal(classifyCoverage(245, 69).coverage, "~107 dias");
  assert.deepEqual(classifyCoverage(6, 18), { state: "attention", coverage: "~10 dias", days: 10 });
  assert.equal(classifyCoverage(8, 11).state, "watch");
  assert.deepEqual(classifyCoverage(44, 1), { state: "stuck", coverage: "Excesso", days: null });
  assert.equal(classifyCoverage(null, 10).coverage, "Indisponível");
});

test("curva A agrega o 80/20 e não trata estoque desconhecido como seguro", () => {
  const table = buildCurveRows([
    { id: "a", name: "A", sales: 80, stockFull: 0, localStock: 4 },
    { id: "b", name: "B", sales: 15, stockFull: 90, localStock: null },
    { id: "c", name: "C", sales: 5, stockFull: 200, localStock: null },
    { id: "d", name: "D", sales: 1, stockFull: 44, localStock: null },
    { id: "e", name: "E", sales: null, stockFull: null, localStock: null },
  ], true);
  assert.deepEqual(table.rows.map((row) => row.id), ["a", "d", "b"]);
  assert.equal(table.rows[0]?.stockLabel, "Full 0 · próprio 4");
  assert.equal(table.replenishCount, 1);
});
