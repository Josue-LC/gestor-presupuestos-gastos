import { NextRequest } from "next/server";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { dateOnly } from "@/lib/accounts";
import { getSession } from "@/lib/auth";
import { D, paymentData, paymentInputSchema } from "@/lib/card-operations";
import { prisma } from "@/lib/db";
import { apiError, apiJson, originRejected, preflight, readJson } from "@/lib/http";
import { auditChanges, DomainError, financialWrite, transactionFailure } from "@/lib/transactions";

export const runtime = "nodejs";
type Context = { params: Promise<{ cardId: string }> };
export function OPTIONS(request: NextRequest) { return preflight(request); }

export async function GET(request: NextRequest, context: Context) {
  try {
    const session = await getSession(request);
    if (!session) return apiError(request, 401, "UNAUTHORIZED", "Sesión inválida o vencida.");
    const { cardId } = await context.params;
    if (!z.uuid().safeParse(cardId).success || !await prisma.card.findFirst({ where: { id: cardId, userId: session.userId } })) {
      return apiError(request, 404, "CARD_NOT_FOUND", "Tarjeta no encontrada.");
    }
    const payments = await prisma.cardPayment.findMany({
      where: { userId: session.userId, cardId }, include: { allocations: true },
      orderBy: [{ paidAt: "desc" }, { id: "desc" }],
    });
    return apiJson(request, payments.map((item) => paymentData(item, item.allocations)));
  } catch (error) {
    return transactionFailure(request, error, "la consulta de pagos de tarjeta");
  }
}

export async function POST(request: NextRequest, context: Context) {
  if (originRejected(request)) return apiError(request, 403, "FORBIDDEN_ORIGIN", "Origen no autorizado.");
  try {
    const session = await getSession(request);
    if (!session) return apiError(request, 401, "UNAUTHORIZED", "Sesión inválida o vencida.");
    const { cardId } = await context.params;
    if (!z.uuid().safeParse(cardId).success) return apiError(request, 404, "CARD_NOT_FOUND", "Tarjeta no encontrada.");
    const parsed = paymentInputSchema.safeParse(await readJson(request));
    if (!parsed.success) return apiError(request, 400, "INVALID_INPUT", "Datos de pago inválidos.");
    const input = parsed.data;
    const result = await financialWrite(async (tx) => {
      const card = await tx.card.findFirst({ where: { id: cardId, userId: session.userId } });
      if (!card) throw new DomainError(404, "CARD_NOT_FOUND", "Tarjeta no encontrada.");
      if (card.status !== "active") throw new DomainError(409, "CARD_ARCHIVED", "La tarjeta está archivada.");
      if (card.type !== "credit") throw new DomainError(400, "NOT_CREDIT_CARD", "Solo las tarjetas de crédito reciben pagos.");
      const account = await tx.account.findFirst({ where: { id: input.sourceAccountId, userId: session.userId } });
      if (!account || account.status !== "active") throw new DomainError(404, "ACCOUNT_NOT_FOUND", "Cuenta de pago no encontrada o archivada.");
      if (input.paidAt < account.openingDate.toISOString().slice(0, 10)) {
        throw new DomainError(400, "DATE_BEFORE_OPENING", "El pago es anterior a la apertura de la cuenta.");
      }
      const purchases = await tx.cardPurchase.findMany({
        where: { userId: session.userId, cardId, status: "active" },
        include: {
          allocations: { where: { payment: { status: "active" } } },
          installments: { include: { allocations: { where: { payment: { status: "active" } } } } },
        },
      });
      const targets: Array<{ type: "single_purchase" | "installment"; id: string; date: Date; remaining: ReturnType<typeof D> }> = [];
      for (const purchase of purchases) {
        if (purchase.purchaseType === "single") {
          targets.push({
            type: "single_purchase", id: purchase.id, date: purchase.purchaseDate,
            remaining: purchase.amount.minus(purchase.allocations.reduce((sum, item) => sum.plus(item.amount), D(0))),
          });
        } else {
          for (const item of purchase.installments) {
            targets.push({
              type: "installment", id: item.id, date: item.dueDate,
              remaining: item.amount.minus(item.allocations.reduce((sum, allocation) => sum.plus(allocation.amount), D(0))),
            });
          }
        }
      }
      targets.sort((a, b) => a.date.getTime() - b.date.getTime() || a.id.localeCompare(b.id));
      let available = D(input.amount);
      const allocations: Array<{ type: "single_purchase" | "installment"; purchaseId: string | null; installmentId: string | null; amount: ReturnType<typeof D> }> = [];
      const requested = input.allocationMode === "automatic"
        ? targets.map((target) => ({ type: target.type, id: target.id, amount: target.remaining }))
        : input.allocations.map((item) => ({
          type: item.type,
          id: item.type === "single_purchase" ? item.purchaseId : item.installmentId,
          amount: D(item.amount),
        }));
      for (const item of requested) {
        if (available.lte(0)) break;
        const target = targets.find((candidate) => candidate.type === item.type && candidate.id === item.id);
        if (!target) throw new DomainError(404, "ALLOCATION_TARGET_NOT_FOUND", "Compra o parcialidad no encontrada en esta tarjeta.");
        const amount = input.allocationMode === "automatic" ? D(Prisma.Decimal.min(available, target.remaining)) : D(item.amount);
        if (amount.lte(0)) continue;
        if (amount.gt(available) || amount.gt(target.remaining)) {
          throw new DomainError(409, "ALLOCATION_EXCEEDED", "La aplicación supera el pago o el saldo pendiente.");
        }
        allocations.push({
          type: target.type, purchaseId: target.type === "single_purchase" ? target.id : null,
          installmentId: target.type === "installment" ? target.id : null, amount,
        });
        available = available.minus(amount);
        target.remaining = target.remaining.minus(amount);
      }
      if (input.allocationMode === "manual" && allocations.length !== input.allocations.length) {
        throw new DomainError(400, "INVALID_ALLOCATIONS", "Todas las aplicaciones manuales deben tener un importe positivo disponible.");
      }
      const transaction = await tx.transaction.create({
        data: {
          userId: session.userId, type: "expense", description: `Pago de tarjeta ${card.name}`,
          category: "Pago de tarjeta", amount: D(input.amount), sourceAccountId: account.id,
          operationDate: dateOnly(input.paidAt),
        },
      });
      await tx.transactionAudit.create({
        data: { userId: session.userId, actorUserId: session.userId, transactionId: transaction.id, action: "created", changes: auditChanges(null, transaction) },
      });
      const payment = await tx.cardPayment.create({
        data: {
          userId: session.userId, cardId, sourceAccountId: account.id,
          transactionId: transaction.id, amount: D(input.amount), paidAt: dateOnly(input.paidAt),
          allocationMode: input.allocationMode,
          allocations: { create: allocations.map((item) => ({ ...item, userId: session.userId })) },
        },
        include: { allocations: true },
      });
      return payment;
    });
    return apiJson(request, paymentData(result, result.allocations), 201);
  } catch (error) {
    return transactionFailure(request, error, "el registro de pago de tarjeta");
  }
}
