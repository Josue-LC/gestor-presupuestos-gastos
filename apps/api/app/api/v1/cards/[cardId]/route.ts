import { NextRequest } from "next/server";
import { Prisma } from "@/generated/prisma/client";
import { z } from "zod";
import { getSession } from "@/lib/auth";
import { creditNet } from "@/lib/card-operations";
import { cardData, cardInputData, cardInputSchema, cardPatchSchema, cardReferencesExist, isCardUniqueViolation } from "@/lib/cards";
import { prisma } from "@/lib/db";
import { apiError, apiJson, originRejected, preflight, readJson } from "@/lib/http";
import { DomainError, financialWrite, transactionFailure } from "@/lib/transactions";

export const runtime = "nodejs";
type Context = { params: Promise<{ cardId: string }> };
export function OPTIONS(request: NextRequest) { return preflight(request); }

export async function GET(request: NextRequest, context: Context) {
  try {
    const session = await getSession(request);
    if (!session) return apiError(request, 401, "UNAUTHORIZED", "Sesión inválida o vencida.");
    const { cardId } = await context.params;
    if (!z.uuid().safeParse(cardId).success) return apiError(request, 404, "CARD_NOT_FOUND", "Tarjeta no encontrada.");
    const card = await prisma.card.findFirst({ where: { id: cardId, userId: session.userId } });
    if (!card) return apiError(request, 404, "CARD_NOT_FOUND", "Tarjeta no encontrada.");
    return apiJson(request, cardData(card));
  } catch (error) {
    console.error("Falló la consulta de tarjeta:", error);
    return apiError(request, 500, "INTERNAL_ERROR", "No fue posible consultar la tarjeta.");
  }
}

export async function PATCH(request: NextRequest, context: Context) {
  if (originRejected(request)) return apiError(request, 403, "FORBIDDEN_ORIGIN", "Origen no autorizado.");
  try {
    const session = await getSession(request);
    if (!session) return apiError(request, 401, "UNAUTHORIZED", "Sesión inválida o vencida.");
    const { cardId } = await context.params;
    if (!z.uuid().safeParse(cardId).success) return apiError(request, 404, "CARD_NOT_FOUND", "Tarjeta no encontrada.");
    const current = await prisma.card.findFirst({ where: { id: cardId, userId: session.userId } });
    if (!current) return apiError(request, 404, "CARD_NOT_FOUND", "Tarjeta no encontrada.");
    if (current.status === "archived") return apiError(request, 409, "CARD_ARCHIVED", "No puedes modificar una tarjeta archivada.");
    const parsed = cardPatchSchema.safeParse(await readJson(request));
    if (!parsed.success) return apiError(request, 400, "INVALID_INPUT", "Datos de tarjeta inválidos.");
    const full = cardInputSchema.safeParse({
      type: current.type,
      name: parsed.data.name ?? current.name,
      institutionId: parsed.data.institutionId ?? current.institutionId,
      linkedAccountId: parsed.data.linkedAccountId !== undefined ? parsed.data.linkedAccountId : current.linkedAccountId,
      paymentAccountId: parsed.data.paymentAccountId !== undefined ? parsed.data.paymentAccountId : current.paymentAccountId,
      creditLimit: parsed.data.creditLimit !== undefined ? parsed.data.creditLimit : current.creditLimit?.toFixed(2) ?? null,
      cutoffDay: parsed.data.cutoffDay !== undefined ? parsed.data.cutoffDay : current.cutoffDay,
      paymentDueDay: parsed.data.paymentDueDay !== undefined ? parsed.data.paymentDueDay : current.paymentDueDay,
    });
    if (!full.success) return apiError(request, 400, "INVALID_INPUT", "Configuración incompatible con el tipo de tarjeta.");
    const data = cardInputData(full.data);
    const missing = await cardReferencesExist(session.userId, data);
    if (missing) return apiError(request, 404, missing, missing === "ACCOUNT_NOT_FOUND" ? "Cuenta no encontrada o archivada." : "Institución no encontrada.");
    const card = await financialWrite(async (tx) => {
      const latest = await tx.card.findFirst({ where: { id: cardId, userId: session.userId } });
      if (!latest || latest.status !== "active") throw new DomainError(409, "CARD_ARCHIVED", "La tarjeta ya no está activa.");
      if (latest.type === "debit" && latest.linkedAccountId !== data.linkedAccountId &&
          await tx.cardPurchase.count({ where: { userId: session.userId, cardId } }) > 0) {
        throw new DomainError(409, "CARD_HAS_PURCHASES", "No se puede cambiar la cuenta vinculada después de registrar compras.");
      }
      if (latest.type === "credit" && data.creditLimit) {
        const { net } = await creditNet(tx, session.userId, cardId);
        if (net.gt(data.creditLimit)) throw new DomainError(409, "LIMIT_BELOW_DEBT", "El límite no puede ser menor que la deuda actual.");
      }
      return tx.card.update({ where: { id: cardId }, data: { ...data, type: undefined } });
    });
    return apiJson(request, cardData(card));
  } catch (error) {
    if (isCardUniqueViolation(error)) return apiError(request, 409, "CARD_EXISTS", "Ya existe una tarjeta activa con ese nombre.");
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") return apiError(request, 409, "INVALID_REFERENCE", "La cuenta o institución ya no está disponible.");
    if (error instanceof DomainError || error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") return transactionFailure(request, error, "la actualización de tarjeta");
    console.error("Falló la actualización de tarjeta:", error);
    return apiError(request, 500, "INTERNAL_ERROR", "No fue posible actualizar la tarjeta.");
  }
}
