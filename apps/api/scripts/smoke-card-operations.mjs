import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";

const baseUrl = process.env.API_BASE_URL ?? "http://localhost:3001";
const origin = process.env.WEB_ORIGIN ?? "http://localhost:3000";
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
const users = [];
const password = `Test-${randomUUID()}!`;

async function call(path, { cookie, body, ...options } = {}) {
  return fetch(`${baseUrl}${path}`, {
    ...options,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { Origin: origin, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(cookie ? { Cookie: cookie } : {}) },
  });
}
async function expect(response, status) {
  assert.equal(response.status, status, await response.clone().text());
  return response;
}
async function json(path, options, status = 200) {
  return (await expect(await call(path, options), status)).json();
}
async function register() {
  const response = await expect(await call("/api/v1/auth/register", {
    method: "POST", body: { email: `card-ops-${randomUUID()}@example.test`, password },
  }), 201);
  const user = await response.json();
  users.push(user.id);
  return { user, cookie: response.headers.get("set-cookie")?.split(";")[0] };
}

await db.connect();
try {
  const first = await register();
  const second = await register();
  const institution = await json("/api/v1/institutions", { method: "POST", cookie: first.cookie, body: { name: "Banco operaciones" } }, 201);
  const account = await json("/api/v1/accounts", {
    method: "POST", cookie: first.cookie,
    body: { name: "Cuenta operaciones", institutionId: institution.id, type: "checking", openingBalance: "100.00", openingDate: "2026-11-01" },
  }, 201);
  const debit = await json("/api/v1/cards", {
    method: "POST", cookie: first.cookie,
    body: { name: "Débito operaciones", institutionId: institution.id, type: "debit", linkedAccountId: account.id },
  }, 201);
  const credit = await json("/api/v1/cards", {
    method: "POST", cookie: first.cookie,
    body: { name: "Crédito operaciones", institutionId: institution.id, type: "credit", creditLimit: "500.00", cutoffDay: 15, paymentDueDay: 5, paymentAccountId: account.id },
  }, 201);
  const debitPath = `/api/v1/cards/${debit.id}`;
  const creditPath = `/api/v1/cards/${credit.id}`;
  const balance = () => json(`/api/v1/accounts/${account.id}/balance?asOfDate=2027-01-31`, { cookie: first.cookie });
  const creditBalance = () => json(`${creditPath}/balance`, { cookie: first.cookie });

  await expect(await call(`${debitPath}/purchases`, {
    method: "POST", cookie: second.cookie,
    body: { description: "Compra ajena", category: "Prueba", amount: "5.00", purchaseDate: "2026-11-10", purchaseType: "single" },
  }), 404);
  await expect(await call(`${debitPath}/purchases`, {
    method: "POST", cookie: first.cookie,
    body: { description: "Invalida", category: "Prueba", amount: "2.00", purchaseDate: "2026-11-10", purchaseType: "single", userId: second.user.id },
  }), 400);
  const debitPurchase = await json(`${debitPath}/purchases`, {
    method: "POST", cookie: first.cookie,
    body: { description: "Débito de prueba", category: "Compras", amount: "20.00", purchaseDate: "2026-11-10", purchaseType: "single" },
  }, 201);
  assert.ok(debitPurchase.transactionId);
  assert.equal((await balance()).balance, "80.00");
  await expect(await call(`/api/v1/transactions/${debitPurchase.transactionId}/cancel`, {
    method: "POST", cookie: first.cookie, body: { reason: "No" },
  }), 409);

  const installmentPurchase = await json(`${creditPath}/purchases`, {
    method: "POST", cookie: first.cookie,
    body: { description: "Plan", category: "Compras", amount: "120.00", purchaseDate: "2026-11-15", purchaseType: "installments", installmentCount: 3, firstDueDate: "2026-12-31", interestType: "none" },
  }, 201);
  assert.equal(installmentPurchase.transactionId, null);
  assert.deepEqual(installmentPurchase.installments.map((item) => item.dueDate), ["2026-12-31", "2027-01-31", "2027-02-28"]);
  assert.deepEqual(installmentPurchase.installments.map((item) => item.amount), ["40.00", "40.00", "40.00"]);
  const singlePurchase = await json(`${creditPath}/purchases`, {
    method: "POST", cookie: first.cookie,
    body: { description: "Una exhibición", category: "Compras", amount: "50.00", purchaseDate: "2026-11-16", purchaseType: "single" },
  }, 201);
  assert.equal((await creditBalance()).debt, "170.00");
  assert.equal((await balance()).balance, "80.00");
  await expect(await call(creditPath, { method: "PATCH", cookie: first.cookie, body: { creditLimit: "100.00" } }), 409);
  await expect(await call(`${creditPath}/archive`, { method: "POST", cookie: first.cookie }), 409);

  const auto = await json(`${creditPath}/payments`, {
    method: "POST", cookie: first.cookie,
    body: { sourceAccountId: account.id, amount: "55.00", paidAt: "2026-11-20", allocationMode: "automatic" },
  }, 201);
  assert.equal(auto.allocatedAmount, "55.00");
  assert.equal((await balance()).balance, "25.00");
  assert.equal((await creditBalance()).debt, "115.00");
  await expect(await call(`/api/v1/card-purchases/${installmentPurchase.id}/cancel`, {
    method: "POST", cookie: first.cookie, body: { reason: "Error" },
  }), 409);
  const manual = await json(`${creditPath}/payments`, {
    method: "POST", cookie: first.cookie,
    body: { sourceAccountId: account.id, amount: "15.00", paidAt: "2026-11-21", allocationMode: "manual", allocations: [{ type: "installment", installmentId: installmentPurchase.installments[0].id, amount: "15.00" }] },
  }, 201);
  assert.equal(manual.allocatedAmount, "15.00");
  assert.equal((await creditBalance()).debt, "100.00");
  assert.equal((await balance()).balance, "10.00");
  await expect(await call(`/api/v1/transactions/${manual.transactionId}`, { method: "PATCH", cookie: first.cookie, body: { amount: "1.00" } }), 409);
  await expect(await call(`/api/v1/card-payments/${manual.id}/cancel`, { method: "POST", cookie: second.cookie, body: { reason: "No" } }), 404);
  await json(`/api/v1/card-payments/${manual.id}/cancel`, { method: "POST", cookie: first.cookie, body: { reason: "Revertir prueba" } });
  assert.equal((await creditBalance()).debt, "115.00");
  assert.equal((await balance()).balance, "25.00");
  await json(`/api/v1/card-payments/${auto.id}/cancel`, { method: "POST", cookie: first.cookie, body: { reason: "Revertir prueba" } });
  assert.equal((await creditBalance()).debt, "170.00");
  assert.equal((await balance()).balance, "80.00");
  await json(`/api/v1/card-purchases/${installmentPurchase.id}/cancel`, { method: "POST", cookie: first.cookie, body: { reason: "Revertir plan" } });
  assert.equal((await creditBalance()).debt, "50.00");
  await json(`/api/v1/card-purchases/${singlePurchase.id}/cancel`, { method: "POST", cookie: first.cookie, body: { reason: "Revertir compra" } });
  assert.equal((await creditBalance()).debt, "0.00");
  await json(`/api/v1/card-purchases/${debitPurchase.id}/cancel`, { method: "POST", cookie: first.cookie, body: { reason: "Revertir débito" } });
  assert.equal((await balance()).balance, "100.00");
  await expect(await call(`${creditPath}/archive`, { method: "POST", cookie: first.cookie }), 200);
  console.log("Operaciones de tarjetas: saldos, parcialidades, pagos, cancelaciones y aislamiento correctos.");
} finally {
  for (const id of users) await db.query("DELETE FROM users WHERE id = $1", [id]);
  await db.end();
}
