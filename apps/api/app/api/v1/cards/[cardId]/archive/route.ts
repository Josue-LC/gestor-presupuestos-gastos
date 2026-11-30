import { NextRequest } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth";
import { cardData } from "@/lib/cards";
import { creditNet } from "@/lib/card-operations";
import { apiError, apiJson, originRejected, preflight } from "@/lib/http";
import { DomainError, financialWrite, transactionFailure } from "@/lib/transactions";

export const runtime = "nodejs";
type Context = { params: Promise<{ cardId: string }> };
export function OPTIONS(request: NextRequest) { return preflight(request); }

export async function POST(request: NextRequest, context: Context) {
  if (originRejected(request)) return apiError(request, 403, "FORBIDDEN_ORIGIN", "Origen no autorizado.");
  try {
    const session = await getSession(request);
    if (!session) return apiError(request, 401, "UNAUTHORIZED", "Sesión inválida o vencida.");
    const { cardId } = await context.params;
    if (!z.uuid().safeParse(cardId).success) return apiError(request, 404, "CARD_NOT_FOUND", "Tarjeta no encontrada.");
    const card = await financialWrite(async (tx) => {
      const current = await tx.card.findFirst({ where: { id: cardId, userId: session.userId } });
      if (!current) throw new DomainError(404, "CARD_NOT_FOUND", "Tarjeta no encontrada.");
      if (current.status === "archived") throw new DomainError(409, "CARD_ARCHIVED", "La tarjeta ya está archivada.");
      if (current.type === "credit") {
        const { net } = await creditNet(tx, session.userId, cardId);
        if (net.gt(0)) throw new DomainError(409, "CARD_HAS_DEBT", "Liquida la deuda antes de archivar la tarjeta.");
      }
      return tx.card.update({ where: { id: cardId }, data: { status: "archived", archivedAt: new Date() } });
    });
    return apiJson(request, cardData(card));
  } catch (error) {
    return transactionFailure(request, error, "el archivo de tarjeta");
  }
}
