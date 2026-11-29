import { Prisma, type Card } from "@/generated/prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";

const positiveMoney = z.string().regex(/^(?!0\.00$)(?:0|[1-9]\d{0,15})\.\d{2}$/);
const common = {
  name: z.string().trim().min(1).max(120),
  institutionId: z.uuid(),
};

export const cardInputSchema = z.discriminatedUnion("type", [
  z.strictObject({
    ...common,
    type: z.literal("debit"),
    linkedAccountId: z.uuid(),
    paymentAccountId: z.null().optional(),
    creditLimit: z.null().optional(),
    cutoffDay: z.null().optional(),
    paymentDueDay: z.null().optional(),
  }),
  z.strictObject({
    ...common,
    type: z.literal("credit"),
    linkedAccountId: z.null().optional(),
    paymentAccountId: z.uuid().nullable().optional(),
    creditLimit: positiveMoney,
    cutoffDay: z.int().min(1).max(31),
    paymentDueDay: z.int().min(1).max(31),
  }),
]);

export const cardPatchSchema = z.strictObject({
  name: common.name.optional(),
  institutionId: common.institutionId.optional(),
  linkedAccountId: z.uuid().nullable().optional(),
  paymentAccountId: z.uuid().nullable().optional(),
  creditLimit: positiveMoney.nullable().optional(),
  cutoffDay: z.int().min(1).max(31).nullable().optional(),
  paymentDueDay: z.int().min(1).max(31).nullable().optional(),
}).refine((data) => Object.keys(data).length > 0);

export const cardStatusSchema = z.enum(["active", "archived"]);
export const cardTypeSchema = z.enum(["debit", "credit"]);

export function cardData(card: Card) {
  return {
    id: card.id,
    name: card.name,
    institutionId: card.institutionId,
    type: card.type,
    linkedAccountId: card.linkedAccountId,
    paymentAccountId: card.paymentAccountId,
    creditLimit: card.creditLimit?.toFixed(2) ?? null,
    cutoffDay: card.cutoffDay,
    paymentDueDay: card.paymentDueDay,
    status: card.status,
    createdAt: card.createdAt.toISOString(),
    updatedAt: card.updatedAt.toISOString(),
    archivedAt: card.archivedAt?.toISOString() ?? null,
  };
}

export async function cardReferencesExist(userId: string, data: {
  institutionId: string;
  linkedAccountId: string | null;
  paymentAccountId: string | null;
}) {
  const [institution, accounts] = await Promise.all([
    prisma.institution.findFirst({ where: { id: data.institutionId, userId }, select: { id: true } }),
    prisma.account.findMany({
      where: {
        userId,
        status: "active",
        id: { in: [data.linkedAccountId, data.paymentAccountId].filter((id): id is string => id !== null) },
      },
      select: { id: true },
    }),
  ]);
  if (!institution) return "INSTITUTION_NOT_FOUND";
  if (data.linkedAccountId && !accounts.some((account) => account.id === data.linkedAccountId)) return "ACCOUNT_NOT_FOUND";
  if (data.paymentAccountId && !accounts.some((account) => account.id === data.paymentAccountId)) return "ACCOUNT_NOT_FOUND";
  return null;
}

export function cardInputData(data: z.infer<typeof cardInputSchema>) {
  return {
    name: data.name,
    institutionId: data.institutionId,
    type: data.type,
    linkedAccountId: data.type === "debit" ? data.linkedAccountId : null,
    paymentAccountId: data.type === "credit" ? data.paymentAccountId ?? null : null,
    creditLimit: data.type === "credit" ? new Prisma.Decimal(data.creditLimit) : null,
    cutoffDay: data.type === "credit" ? data.cutoffDay : null,
    paymentDueDay: data.type === "credit" ? data.paymentDueDay : null,
  };
}

export function isCardUniqueViolation(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}
