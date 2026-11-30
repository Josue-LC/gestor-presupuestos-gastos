import { NextRequest } from "next/server";
import { z } from "zod";
import { dateOnly } from "@/lib/accounts";
import { getSession } from "@/lib/auth";
import { creditNet, D, installmentsFor, purchaseData, purchaseInputSchema } from "@/lib/card-operations";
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
    const purchases = await prisma.cardPurchase.findMany({
      where: { userId: session.userId, cardId },
      include: { installments: { orderBy: { number: "asc" }, include: { allocations: { where: { payment: { status: "active" } } } } } },
      orderBy: [{ purchaseDate: "desc" }, { id: "desc" }],
    });
    return apiJson(request, purchases.map((item) => purchaseData(item, item.installments)));
  } catch (error) {
    return transactionFailure(request, error, "la consulta de compras de tarjeta");
  }
}

export async function POST(request: NextRequest, context: Context) {
  if (originRejected(request)) return apiError(request, 403, "FORBIDDEN_ORIGIN", "Origen no autorizado.");
  try {
    const session = await getSession(request);
    if (!session) return apiError(request, 401, "UNAUTHORIZED", "Sesión inválida o vencida.");
    const { cardId } = await context.params;
    if (!z.uuid().safeParse(cardId).success) return apiError(request, 404, "CARD_NOT_FOUND", "Tarjeta no encontrada.");
    const parsed = purchaseInputSchema.safeParse(await readJson(request));
    if (!parsed.success) return apiError(request, 400, "INVALID_INPUT", "Datos de compra inválidos.");
    const input = parsed.data;
    const schedule = installmentsFor(input);
    const created = await financialWrite(async (tx) => {
      const card = await tx.card.findFirst({ where: { id: cardId, userId: session.userId } });
      if (!card) throw new DomainError(404, "CARD_NOT_FOUND", "Tarjeta no encontrada.");
      if (card.status !== "active") throw new DomainError(409, "CARD_ARCHIVED", "La tarjeta está archivada.");
      if (card.type === "debit" && input.purchaseType !== "single") {
        throw new DomainError(400, "INVALID_PURCHASE_TYPE", "Débito solo admite compras de una exhibición.");
      }
      let transactionId: string | null = null;
      if (card.type === "debit") {
        const account = await tx.account.findFirst({ where: { id: card.linkedAccountId!, userId: session.userId } });
        if (!account || account.status !== "active") throw new DomainError(409, "ACCOUNT_INACTIVE", "La cuenta de débito no está activa.");
        if (input.purchaseDate < account.openingDate.toISOString().slice(0, 10)) {
          throw new DomainError(400, "DATE_BEFORE_OPENING", "La compra es anterior a la apertura de la cuenta.");
        }
        const transaction = await tx.transaction.create({
          data: {
            userId: session.userId, type: "expense", description: input.description,
            category: input.category, amount: D(input.amount), sourceAccountId: account.id,
            operationDate: dateOnly(input.purchaseDate),
          },
        });
        transactionId = transaction.id;
        await tx.transactionAudit.create({
          data: { userId: session.userId, actorUserId: session.userId, transactionId, action: "created", changes: auditChanges(null, transaction) },
        });
      } else {
        const { net: owing } = await creditNet(tx, session.userId, cardId);
        const newCharge = schedule.length ? schedule.reduce((sum, row) => sum.plus(row.amount), D(0)) : D(input.amount);
        if ((owing.gt(0) ? owing : D(0)).plus(newCharge).gt(card.creditLimit!)) {
          throw new DomainError(409, "CREDIT_LIMIT_EXCEEDED", "La compra supera el crédito disponible.");
        }
      }
      const interestAmount = input.purchaseType === "installments"
        ? schedule.reduce((sum, row) => sum.plus(row.interestAmount), D(0)) : D(0);
      const purchase = await tx.cardPurchase.create({
        data: {
          userId: session.userId, cardId, transactionId,
          description: input.description, category: input.category,
          amount: D(input.amount), purchaseDate: dateOnly(input.purchaseDate),
          purchaseType: input.purchaseType,
          interestType: input.purchaseType === "installments" ? input.interestType : "none",
          interestAmount,
          annualInterestRate: input.purchaseType === "installments" && input.interestType === "annual_rate" ? D(input.annualInterestRate) : null,
          installments: schedule.length ? { create: schedule.map((item) => ({ ...item, userId: session.userId })) } : undefined,
        },
        include: { installments: { orderBy: { number: "asc" } } },
      });
      return purchase;
    });
    return apiJson(request, purchaseData(created, created.installments), 201);
  } catch (error) {
    return transactionFailure(request, error, "el registro de compra de tarjeta");
  }
}
