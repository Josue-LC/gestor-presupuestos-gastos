import { NextRequest } from "next/server";
import { cardData, cardInputData, cardInputSchema, cardReferencesExist, cardStatusSchema, cardTypeSchema, isCardUniqueViolation } from "@/lib/cards";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { apiError, apiJson, originRejected, preflight, readJson } from "@/lib/http";

export const runtime = "nodejs";
export function OPTIONS(request: NextRequest) { return preflight(request); }

export async function GET(request: NextRequest) {
  try {
    const session = await getSession(request);
    if (!session) return apiError(request, 401, "UNAUTHORIZED", "Sesión inválida o vencida.");
    const rawStatus = request.nextUrl.searchParams.get("status");
    const rawType = request.nextUrl.searchParams.get("type");
    const status = rawStatus === null ? null : cardStatusSchema.safeParse(rawStatus);
    const type = rawType === null ? null : cardTypeSchema.safeParse(rawType);
    if ((status && !status.success) || (type && !type.success)) {
      return apiError(request, 400, "INVALID_FILTER", "Filtro de tarjeta inválido.");
    }
    const cards = await prisma.card.findMany({
      where: {
        userId: session.userId,
        ...(status?.success ? { status: status.data } : {}),
        ...(type?.success ? { type: type.data } : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    return apiJson(request, cards.map(cardData));
  } catch (error) {
    console.error("Falló la consulta de tarjetas:", error);
    return apiError(request, 500, "INTERNAL_ERROR", "No fue posible consultar las tarjetas.");
  }
}

export async function POST(request: NextRequest) {
  if (originRejected(request)) return apiError(request, 403, "FORBIDDEN_ORIGIN", "Origen no autorizado.");
  try {
    const session = await getSession(request);
    if (!session) return apiError(request, 401, "UNAUTHORIZED", "Sesión inválida o vencida.");
    const parsed = cardInputSchema.safeParse(await readJson(request));
    if (!parsed.success) return apiError(request, 400, "INVALID_INPUT", "Datos de tarjeta inválidos.");
    const data = cardInputData(parsed.data);
    const missing = await cardReferencesExist(session.userId, data);
    if (missing) return apiError(request, 404, missing, missing === "ACCOUNT_NOT_FOUND" ? "Cuenta no encontrada o archivada." : "Institución no encontrada.");
    const card = await prisma.card.create({ data: { ...data, userId: session.userId } });
    return apiJson(request, cardData(card), 201);
  } catch (error) {
    if (isCardUniqueViolation(error)) return apiError(request, 409, "CARD_EXISTS", "Ya existe una tarjeta activa con ese nombre.");
    console.error("Falló la creación de tarjeta:", error);
    return apiError(request, 500, "INTERNAL_ERROR", "No fue posible crear la tarjeta.");
  }
}
