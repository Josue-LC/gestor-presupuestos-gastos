import { Prisma, type CardPurchase, type CardInstallment, type CardPayment, type CardPaymentAllocation } from "@/generated/prisma/client";
import { z } from "zod";
import { dateOnly } from "@/lib/accounts";
import { DomainError } from "@/lib/transactions";

const money = z.string().regex(/^(?!0\.00$)(?:0|[1-9]\d{0,15})\.\d{2}$/);
const rate = z.string().regex(/^(?:0|[1-9]\d{0,3})\.\d{4}$/).refine((value) => Number(value) > 0 && Number(value) <= 1000);
const commonPurchase = {
  description: z.string().trim().min(1).max(255),
  category: z.string().trim().min(1).max(120),
  amount: money,
  purchaseDate: z.iso.date(),
};
export const purchaseInputSchema = z.union([
  z.strictObject({ ...commonPurchase, purchaseType: z.literal("single") }),
  z.strictObject({
    ...commonPurchase,
    purchaseType: z.literal("installments"),
    installmentCount: z.int().min(2).max(120),
    firstDueDate: z.iso.date(),
    interestType: z.literal("none"),
  }),
  z.strictObject({
    ...commonPurchase,
    purchaseType: z.literal("installments"),
    installmentCount: z.int().min(2).max(120),
    firstDueDate: z.iso.date(),
    interestType: z.literal("fixed"),
    interestAmount: money,
  }),
  z.strictObject({
    ...commonPurchase,
    purchaseType: z.literal("installments"),
    installmentCount: z.int().min(2).max(120),
    firstDueDate: z.iso.date(),
    interestType: z.literal("annual_rate"),
    annualInterestRate: rate,
  }),
]);

export const paymentInputSchema = z.discriminatedUnion("allocationMode", [
  z.strictObject({
    sourceAccountId: z.uuid(), amount: money, paidAt: z.iso.date(),
    allocationMode: z.literal("automatic"),
  }),
  z.strictObject({
    sourceAccountId: z.uuid(), amount: money, paidAt: z.iso.date(),
    allocationMode: z.literal("manual"),
    allocations: z.array(z.discriminatedUnion("type", [
      z.strictObject({ type: z.literal("single_purchase"), purchaseId: z.uuid(), amount: money }),
      z.strictObject({ type: z.literal("installment"), installmentId: z.uuid(), amount: money }),
    ])).min(1).max(120),
  }),
]);

export const cancelCardOperationSchema = z.strictObject({ reason: z.string().trim().min(1).max(1000) });
export const D = (value: string | number | Prisma.Decimal) => new Prisma.Decimal(value);
const zero = D(0);

export async function creditNet(tx: Prisma.TransactionClient, userId: string, cardId: string) {
  const [purchases, payments] = await Promise.all([
    tx.cardPurchase.findMany({
      where: { userId, cardId, status: "active" }, include: { installments: true },
    }),
    tx.cardPayment.aggregate({ where: { userId, cardId, status: "active" }, _sum: { amount: true } }),
  ]);
  const charges = purchases.reduce((sum, purchase) => sum.plus(
    purchase.purchaseType === "single" ? purchase.amount : purchase.installments.reduce((total, item) => total.plus(item.amount), D(0))
  ), D(0));
  const paid = payments._sum.amount ?? D(0);
  return { charges, paid, net: charges.minus(paid) };
}
const cents = (value: Prisma.Decimal) => BigInt(value.mul(100).toFixed(0));
const fromCents = (value: bigint) => D(value.toString()).div(100);
const round = (value: Prisma.Decimal) => D(value.toFixed(2, Prisma.Decimal.ROUND_HALF_UP));

export function addMonthsClamped(value: string, months: number) {
  const [year, month, day] = value.split("-").map(Number);
  const target = month - 1 + months;
  const y = year + Math.floor(target / 12);
  const m = target % 12;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return `${y}-${String(m + 1).padStart(2, "0")}-${String(Math.min(day, last)).padStart(2, "0")}`;
}

export function installmentsFor(input: z.infer<typeof purchaseInputSchema>) {
  if (input.purchaseType === "single") return [];
  if (input.firstDueDate <= input.purchaseDate) {
    throw new DomainError(400, "INVALID_DUE_DATE", "La primera parcialidad debe ser posterior a la compra.");
  }
  const principal = D(input.amount);
  const count = input.installmentCount;
  if (cents(principal) < BigInt(count)) {
    throw new DomainError(400, "AMOUNT_TOO_SMALL", "El importe debe permitir una cantidad positiva en cada parcialidad.");
  }
  const rows: Array<{ number: number; dueDate: Date; principalAmount: Prisma.Decimal; interestAmount: Prisma.Decimal; amount: Prisma.Decimal }> = [];
  if (input.interestType === "annual_rate") {
    const monthlyRate = D(input.annualInterestRate).div(1200);
    const monthlyPayment = round(principal.mul(monthlyRate).div(D(1).minus(D(1).plus(monthlyRate).pow(-count))));
    let remaining = principal;
    for (let index = 0; index < count; index++) {
      const interest = round(remaining.mul(monthlyRate));
      const capital = index === count - 1 ? remaining : Prisma.Decimal.min(remaining, monthlyPayment.minus(interest));
      if (capital.lte(0)) throw new DomainError(400, "INVALID_INTEREST", "La tasa no permite amortizar el capital.");
      rows.push({
        number: index + 1,
        dueDate: dateOnly(addMonthsClamped(input.firstDueDate, index)),
        principalAmount: capital,
        interestAmount: interest,
        amount: capital.plus(interest),
      });
      remaining = remaining.minus(capital);
    }
  } else {
    const principalCents = cents(principal);
    const interestCents = input.interestType === "fixed" ? cents(D(input.interestAmount)) : 0n;
    const totalCents = principalCents + interestCents;
    for (let index = 0; index < count; index++) {
      const i = BigInt(index);
      const n = BigInt(count);
      const capital = fromCents(principalCents / n + (i < principalCents % n ? 1n : 0n));
      const total = fromCents(totalCents / n + (i < totalCents % n ? 1n : 0n));
      rows.push({
        number: index + 1,
        dueDate: dateOnly(addMonthsClamped(input.firstDueDate, index)),
        principalAmount: capital,
        interestAmount: total.minus(capital),
        amount: total,
      });
    }
  }
  const total = rows.reduce((sum, row) => sum.plus(row.amount), zero);
  if (total.gte(D("10000000000000000"))) {
    throw new DomainError(400, "AMOUNT_TOO_LARGE", "El total del plan excede el límite de importe.");
  }
  return rows;
}

export function purchaseData(purchase: CardPurchase, installments: Array<CardInstallment & { allocations?: CardPaymentAllocation[] }> = []) {
  return {
    id: purchase.id, cardId: purchase.cardId, transactionId: purchase.transactionId,
    description: purchase.description, category: purchase.category,
    amount: purchase.amount.toFixed(2), purchaseDate: purchase.purchaseDate.toISOString().slice(0, 10),
    purchaseType: purchase.purchaseType, interestType: purchase.interestType,
    interestAmount: purchase.interestAmount.toFixed(2),
    annualInterestRate: purchase.annualInterestRate?.toFixed(4) ?? null,
    status: purchase.status, createdAt: purchase.createdAt.toISOString(),
    cancelledAt: purchase.cancelledAt?.toISOString() ?? null,
    installments: installments.map((item) => ({
      id: item.id, number: item.number, dueDate: item.dueDate.toISOString().slice(0, 10),
      principalAmount: item.principalAmount.toFixed(2),
      interestAmount: item.interestAmount.toFixed(2), amount: item.amount.toFixed(2),
      paidAmount: (item.allocations ?? []).reduce((sum, allocation) => sum.plus(allocation.amount), zero).toFixed(2),
    })),
  };
}

export function paymentData(payment: CardPayment, allocations: CardPaymentAllocation[] = []) {
  const allocated = allocations.reduce((sum, item) => sum.plus(item.amount), zero);
  return {
    id: payment.id, cardId: payment.cardId, transactionId: payment.transactionId,
    sourceAccountId: payment.sourceAccountId, amount: payment.amount.toFixed(2),
    paidAt: payment.paidAt.toISOString().slice(0, 10), allocationMode: payment.allocationMode,
    status: payment.status, createdAt: payment.createdAt.toISOString(),
    cancelledAt: payment.cancelledAt?.toISOString() ?? null,
    allocatedAmount: allocated.toFixed(2), unappliedAmount: payment.amount.minus(allocated).toFixed(2),
    allocations: allocations.map((item) => ({
      id: item.id, type: item.type, purchaseId: item.purchaseId,
      installmentId: item.installmentId, amount: item.amount.toFixed(2),
    })),
  };
}
