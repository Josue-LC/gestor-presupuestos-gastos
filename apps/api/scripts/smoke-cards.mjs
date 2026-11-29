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
    headers: {
      Origin: origin,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(cookie ? { Cookie: cookie } : {}),
    },
  });
}

async function expect(response, status) {
  assert.equal(response.status, status, await response.clone().text());
  return response;
}

async function register() {
  const response = await expect(await call("/api/v1/auth/register", {
    method: "POST",
    body: { email: `cards-${randomUUID()}@example.test`, password },
  }), 201);
  const user = await response.json();
  users.push(user.id);
  return { user, cookie: response.headers.get("set-cookie")?.split(";")[0] };
}

await db.connect();
try {
  const first = await register();
  const second = await register();
  const institution = await (await expect(await call("/api/v1/institutions", {
    method: "POST", cookie: first.cookie, body: { name: "Banco tarjetas" },
  }), 201)).json();
  const account = await (await expect(await call("/api/v1/accounts", {
    method: "POST", cookie: first.cookie,
    body: { name: "Cuenta tarjetas", institutionId: institution.id, type: "checking", openingBalance: "100.00", openingDate: "2026-11-01" },
  }), 201)).json();
  const debitInput = { name: "Débito", institutionId: institution.id, type: "debit", linkedAccountId: account.id };
  await expect(await call("/api/v1/cards"), 401);
  await expect(await call("/api/v1/cards", { method: "POST", cookie: second.cookie, body: debitInput }), 404);
  await expect(await call("/api/v1/cards", { method: "POST", cookie: first.cookie, body: { ...debitInput, userId: second.user.id } }), 400);
  await expect(await call("/api/v1/cards", { method: "POST", cookie: first.cookie, body: { ...debitInput, creditLimit: "10.00" } }), 400);
  const debit = await (await expect(await call("/api/v1/cards", { method: "POST", cookie: first.cookie, body: debitInput }), 201)).json();
  assert.equal(debit.linkedAccountId, account.id);
  await expect(await call("/api/v1/cards", { method: "POST", cookie: first.cookie, body: { ...debitInput, name: "débito" } }), 409);
  const credit = await (await expect(await call("/api/v1/cards", {
    method: "POST", cookie: first.cookie,
    body: { name: "Crédito", institutionId: institution.id, type: "credit", creditLimit: "5000.00", cutoffDay: 15, paymentDueDay: 5, paymentAccountId: account.id },
  }), 201)).json();
  assert.equal(credit.creditLimit, "5000.00");
  assert.equal((await (await call("/api/v1/cards?type=credit", { cookie: first.cookie })).json()).length, 1);
  assert.deepEqual(await (await call("/api/v1/cards", { cookie: second.cookie })).json(), []);
  const path = `/api/v1/cards/${credit.id}`;
  await expect(await call(path, { cookie: second.cookie }), 404);
  await expect(await call(path, { method: "PATCH", cookie: first.cookie, body: { type: "debit" } }), 400);
  await expect(await call(path, { method: "PATCH", cookie: first.cookie, body: { cutoffDay: 32 } }), 400);
  const edited = await (await expect(await call(path, { method: "PATCH", cookie: first.cookie, body: { creditLimit: "6500.00" } }), 200)).json();
  assert.equal(edited.creditLimit, "6500.00");
  assert.equal((await (await expect(await call(`${path}/archive`, { method: "POST", cookie: first.cookie }), 200)).json()).status, "archived");
  await expect(await call(path, { method: "PATCH", cookie: first.cookie, body: { name: "Otra" } }), 409);
  assert.equal((await (await expect(await call(`${path}/restore`, { method: "POST", cookie: first.cookie }), 200)).json()).status, "active");
  assert.equal((await (await call(`/api/v1/cards/${debit.id}`, { cookie: first.cookie })).json()).type, "debit");
  console.log("Tarjetas: débito, crédito, validaciones, aislamiento y archivo/restauración correctos.");
} finally {
  for (const id of users) await db.query("DELETE FROM users WHERE id = $1", [id]);
  await db.end();
}
