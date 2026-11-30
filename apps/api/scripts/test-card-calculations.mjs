import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import ts from "typescript";

const require = createRequire(import.meta.url);
const { Decimal } = require("@prisma/client/runtime/client");
const source = readFileSync(new URL("../lib/card-operations.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const module = { exports: {} };
vm.runInNewContext(compiled, {
  module,
  exports: module.exports,
  require(name) {
    if (name === "@/generated/prisma/client") return { Prisma: { Decimal } };
    if (name === "@/lib/accounts") return { dateOnly: (value) => new Date(`${value}T00:00:00.000Z`) };
    if (name === "@/lib/transactions") return { DomainError: class extends Error {} };
    return require(name);
  },
});

const { installmentsFor, purchaseInputSchema } = module.exports;
function plan(extra) {
  const input = purchaseInputSchema.parse({
    description: "Prueba", category: "Pruebas", amount: "100.01",
    purchaseDate: "2026-11-20", purchaseType: "installments",
    installmentCount: 3, firstDueDate: "2026-12-31", ...extra,
  });
  return installmentsFor(input);
}
const none = plan({ interestType: "none" });
assert.deepEqual(Array.from(none, (item) => item.amount.toFixed(2)), ["33.34", "33.34", "33.33"]);
assert.deepEqual(Array.from(none, (item) => item.dueDate.toISOString().slice(0, 10)), ["2026-12-31", "2027-01-31", "2027-02-28"]);
assert.equal(none.reduce((sum, item) => sum.plus(item.principalAmount), new Decimal(0)).toFixed(2), "100.01");

const fixed = plan({ interestType: "fixed", interestAmount: "10.00" });
assert.equal(fixed.reduce((sum, item) => sum.plus(item.amount), new Decimal(0)).toFixed(2), "110.01");
assert.equal(fixed.reduce((sum, item) => sum.plus(item.interestAmount), new Decimal(0)).toFixed(2), "10.00");

const annual = plan({ interestType: "annual_rate", annualInterestRate: "12.0000" });
assert.equal(annual.reduce((sum, item) => sum.plus(item.principalAmount), new Decimal(0)).toFixed(2), "100.01");
assert.ok(annual[0].interestAmount.gt(annual[2].interestAmount));
assert.ok(annual.every((item) => item.amount.eq(item.principalAmount.plus(item.interestAmount))));

assert.equal(purchaseInputSchema.safeParse({
  description: "Prueba", category: "Pruebas", amount: "1.00",
  purchaseDate: "2026-11-20", purchaseType: "single", interestAmount: "2.00",
}).success, false);

console.log("Cálculos de parcialidades: redondeo, cierre de mes e intereses correctos.");
