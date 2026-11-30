import { NextRequest } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth";
import { creditNet, D } from "@/lib/card-operations";
import { prisma } from "@/lib/db";
import { apiError, apiJson, preflight } from "@/lib/http";
import { transactionFailure } from "@/lib/transactions";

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
    if (card.type !== "credit") return apiError(request, 400, "NOT_CREDIT_CARD", "La tarjeta de débito no tiene deuda de crédito.");
    const { charges, paid, net } = await creditNet(prisma, session.userId, cardId);
    return apiJson(request, {
      cardId, currency: "MXN", creditLimit: card.creditLimit!.toFixed(2),
      totalCharges: charges.toFixed(2), totalPayments: paid.toFixed(2),
      debt: (net.gt(0) ? net : D(0)).toFixed(2),
      creditBalance: (net.lt(0) ? net.abs() : D(0)).toFixed(2),
      availableCredit: D(card.creditLimit!).minus(net.gt(0) ? net : D(0)).toFixed(2),
    });
  } catch (error) {
    return transactionFailure(request, error, "el cálculo de deuda de tarjeta");
  }
}
