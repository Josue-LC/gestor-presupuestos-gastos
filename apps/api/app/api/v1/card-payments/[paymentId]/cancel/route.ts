import { NextRequest } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth";
import { cancelCardOperationSchema, paymentData } from "@/lib/card-operations";
import { apiError, apiJson, originRejected, preflight, readJson } from "@/lib/http";
import { auditChanges, DomainError, financialWrite, transactionFailure } from "@/lib/transactions";

export const runtime = "nodejs";
type Context = { params: Promise<{ paymentId: string }> };
export function OPTIONS(request: NextRequest) { return preflight(request); }

export async function POST(request: NextRequest, context: Context) {
  if (originRejected(request)) return apiError(request, 403, "FORBIDDEN_ORIGIN", "Origen no autorizado.");
  try {
    const session = await getSession(request);
    if (!session) return apiError(request, 401, "UNAUTHORIZED", "Sesión inválida o vencida.");
    const { paymentId } = await context.params;
    if (!z.uuid().safeParse(paymentId).success) return apiError(request, 404, "PAYMENT_NOT_FOUND", "Pago no encontrado.");
    const parsed = cancelCardOperationSchema.safeParse(await readJson(request));
    if (!parsed.success) return apiError(request, 400, "INVALID_INPUT", "Motivo de cancelación inválido.");
    const payment = await financialWrite(async (tx) => {
      const current = await tx.cardPayment.findFirst({ where: { id: paymentId, userId: session.userId }, include: { allocations: true } });
      if (!current) throw new DomainError(404, "PAYMENT_NOT_FOUND", "Pago no encontrado.");
      if (current.status !== "active") throw new DomainError(409, "PAYMENT_CANCELLED", "El pago ya está cancelado.");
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
      return tx.cardPayment.update({
        where: { id: paymentId }, data: { status: "cancelled", cancelledAt: new Date() },
        include: { allocations: true },
      });
    });
    return apiJson(request, paymentData(payment, payment.allocations));
  } catch (error) {
    return transactionFailure(request, error, "la cancelación de pago de tarjeta");
  }
}
