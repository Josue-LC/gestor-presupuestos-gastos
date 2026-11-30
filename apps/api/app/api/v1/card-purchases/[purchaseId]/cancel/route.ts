import { NextRequest } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth";
import { cancelCardOperationSchema, purchaseData } from "@/lib/card-operations";
import { apiError, apiJson, originRejected, preflight, readJson } from "@/lib/http";
import { auditChanges, DomainError, financialWrite, transactionFailure } from "@/lib/transactions";

export const runtime = "nodejs";
type Context = { params: Promise<{ purchaseId: string }> };
export function OPTIONS(request: NextRequest) { return preflight(request); }

export async function POST(request: NextRequest, context: Context) {
  if (originRejected(request)) return apiError(request, 403, "FORBIDDEN_ORIGIN", "Origen no autorizado.");
  try {
    const session = await getSession(request);
    if (!session) return apiError(request, 401, "UNAUTHORIZED", "Sesión inválida o vencida.");
    const { purchaseId } = await context.params;
    if (!z.uuid().safeParse(purchaseId).success) return apiError(request, 404, "PURCHASE_NOT_FOUND", "Compra no encontrada.");
    const parsed = cancelCardOperationSchema.safeParse(await readJson(request));
    if (!parsed.success) return apiError(request, 400, "INVALID_INPUT", "Motivo de cancelación inválido.");
    const purchase = await financialWrite(async (tx) => {
      const current = await tx.cardPurchase.findFirst({
        where: { id: purchaseId, userId: session.userId },
        include: { installments: true },
      });
      if (!current) throw new DomainError(404, "PURCHASE_NOT_FOUND", "Compra no encontrada.");
      if (current.status !== "active") throw new DomainError(409, "PURCHASE_CANCELLED", "La compra ya está cancelada.");
      const allocations = await tx.cardPaymentAllocation.count({
        where: {
          userId: session.userId, payment: { status: "active" },
          OR: [{ purchaseId }, { installmentId: { in: current.installments.map((item) => item.id) } }],
        },
      });
      if (allocations > 0) throw new DomainError(409, "PURCHASE_HAS_PAYMENTS", "La compra ya tiene pagos aplicados.");
      if (current.transactionId) {
        const before = await tx.transaction.findUniqueOrThrow({ where: { id: current.transactionId } });
        const after = await tx.transaction.update({
          where: { id: current.transactionId },
          data: { status: "cancelled", cancellationReason: parsed.data.reason },
        });
        await tx.transactionAudit.create({
          data: {
            userId: session.userId, actorUserId: session.userId, transactionId: before.id,
            action: "cancelled", reason: parsed.data.reason, changes: auditChanges(before, after),
          },
        });
      }
      return tx.cardPurchase.update({
        where: { id: purchaseId }, data: { status: "cancelled", cancelledAt: new Date() },
        include: { installments: true },
      });
    });
    return apiJson(request, purchaseData(purchase, purchase.installments));
  } catch (error) {
    return transactionFailure(request, error, "la cancelación de compra de tarjeta");
  }
}
