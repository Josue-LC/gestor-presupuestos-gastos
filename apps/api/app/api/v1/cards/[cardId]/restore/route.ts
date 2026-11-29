import { NextRequest } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth";
import { cardData, cardReferencesExist, isCardUniqueViolation } from "@/lib/cards";
import { prisma } from "@/lib/db";
import { apiError, apiJson, originRejected, preflight } from "@/lib/http";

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
    const card = await prisma.card.findFirst({ where: { id: cardId, userId: session.userId } });
    if (!card) return apiError(request, 404, "CARD_NOT_FOUND", "Tarjeta no encontrada.");
    if (card.status === "active") return apiError(request, 409, "CARD_ACTIVE", "La tarjeta ya está activa.");
    const missing = await cardReferencesExist(session.userId, card);
    if (missing) return apiError(request, 409, "CARD_REFERENCE_INACTIVE", "La institución o cuenta vinculada ya no está disponible.");
    const changed = await prisma.card.updateMany({
      where: { id: cardId, userId: session.userId, status: "archived" },
      data: { status: "active", archivedAt: null },
    });
    if (changed.count === 0) return apiError(request, 409, "CARD_ACTIVE", "La tarjeta ya está activa.");
    return apiJson(request, cardData(await prisma.card.findUniqueOrThrow({ where: { id: cardId } })));
  } catch (error) {
    if (isCardUniqueViolation(error)) return apiError(request, 409, "CARD_EXISTS", "Ya existe una tarjeta activa con ese nombre.");
    console.error("Falló la restauración de tarjeta:", error);
    return apiError(request, 500, "INTERNAL_ERROR", "No fue posible restaurar la tarjeta.");
  }
}
