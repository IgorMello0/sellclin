import { z } from 'zod'
import type { Prisma, PrismaClient } from '@prisma/client'
import { prisma } from '../prisma.js'
import { isPlatformAdmin } from '../middleware/platform-admin.js'
import { manualRenewalInput, PlatformOperationError } from './platform-clinics.js'

type Db = Prisma.TransactionClient | PrismaClient
export const profileInput = z.object({
  contactName: z.string().trim().max(160).nullable(),
  contactEmail: z.union([z.string().trim().email().max(254), z.literal('')]).nullable(),
  contactPhone: z.string().trim().max(40).nullable(),
  priceCents: z.number().int().min(0).max(100000000).nullable(),
  implementation: z.enum(['not_started', 'scheduled', 'in_progress', 'completed']),
  notes: z.string().trim().max(10000).nullable(),
}).strict()
export const paymentInput = manualRenewalInput.extend({
  requestId: z.string().uuid(), amountCents: z.number().int().positive().max(100000000),
  paidAt: z.string().datetime({ offset: true }).refine(value => new Date(value).getTime() <= Date.now() + 300000, 'Pagamento não pode estar no futuro.'),
  method: z.enum(['pix', 'transferencia', 'cartao', 'boleto', 'dinheiro', 'link', 'outro']),
  reference: z.string().trim().max(160).default(''), notes: z.string().trim().max(1000).default(''),
}).strict()
export const accessInput = z.object({ active: z.boolean(), reason: z.string().trim().min(5).max(500) }).strict()

export async function contractEvent(db: Db, companyId: number, actorId: number, kind: string, data: unknown) {
  return db.platformContractEvent.create({ data: { companyId, actorId, kind, data: JSON.parse(JSON.stringify(data)) } })
}

export async function savePlatformProfile(companyId: number, input: z.infer<typeof profileInput>, actorId: number) {
  return prisma.$transaction(async tx => {
    const company = await tx.empresa.findUnique({ where: { id: companyId }, select: { id: true } })
    if (!company) throw new PlatformOperationError('Clínica não encontrada.', 404)
    const before = await tx.platformClientProfile.findUnique({ where: { companyId } })
    const data = { ...input, contactEmail: input.contactEmail?.toLowerCase() || null }
    const profile = await tx.platformClientProfile.upsert({ where: { companyId }, create: { companyId, ...data }, update: data })
    await contractEvent(tx, companyId, actorId, 'profile_updated', { before, after: profile })
    return profile
  })
}

function sameReceipt(existing: any, companyId: number, input: z.infer<typeof paymentInput>) {
  return existing.companyId === companyId && existing.amountCents === input.amountCents &&
    existing.paidAt.toISOString() === new Date(input.paidAt).toISOString() && existing.method === input.method &&
    (existing.reference || '') === input.reference && (existing.notes || '') === input.notes &&
    existing.planCode === input.planCode && existing.billingCycle === input.billingCycle &&
    existing.accessEndsAt.toISOString() === new Date(input.accessEndsAt).toISOString()
}
export async function recordPlatformPayment(companyId: number, input: z.infer<typeof paymentInput>, actorId: number) {
  const replay = async () => {
    const existing = await prisma.platformPayment.findUnique({ where: { requestId: input.requestId } })
    if (existing && !sameReceipt(existing, companyId, input)) throw new PlatformOperationError('Esta operação já foi usada para outro pagamento. Reabra o formulário.')
    return existing
  }
  const existing = await replay()
  if (existing) return { paymentId: existing.id, replayed: true }
  try {
    return await prisma.$transaction(async tx => {
      // Serialize renewal/payment mutations for this contract.
      await tx.$queryRaw`SELECT id FROM company_subscriptions WHERE company_id = ${companyId} FOR UPDATE`
      const concurrent = await tx.platformPayment.findUnique({ where: { requestId: input.requestId } })
      if (concurrent) {
        if (!sameReceipt(concurrent, companyId, input)) throw new PlatformOperationError('Esta operação já foi usada para outro pagamento. Reabra o formulário.')
        return { paymentId: concurrent.id, replayed: true }
      }
      const subscription = await tx.companySubscription.findUnique({ where: { companyId } })
      if (!subscription || subscription.accessSource !== 'manual' || subscription.abacateSubscriptionId) throw new PlatformOperationError('Registre por aqui somente pagamentos de contratos manuais.')
      if (subscription.manualAccessEndsAt && new Date(input.accessEndsAt) <= subscription.manualAccessEndsAt) throw new PlatformOperationError('O novo período precisa terminar depois da validade atual. Nenhum pagamento foi registrado.')
      const payment = await tx.platformPayment.create({ data: {
        companyId, actorId, requestId: input.requestId, amountCents: input.amountCents,
        paidAt: new Date(input.paidAt), method: input.method, reference: input.reference || null, notes: input.notes || null,
        planCode: input.planCode, billingCycle: input.billingCycle, previousAccessEndsAt: subscription.manualAccessEndsAt,
        accessEndsAt: new Date(input.accessEndsAt),
      } })
      await tx.companySubscription.update({ where: { companyId }, data: {
        planCode: input.planCode, billingCycle: input.billingCycle, status: 'active',
        manualAccessEndsAt: new Date(input.accessEndsAt), currentPeriodEndsAt: new Date(input.accessEndsAt),
      } })
      await tx.empresa.update({ where: { id: companyId }, data: { plan: input.planCode }, select: { id: true } })
      await contractEvent(tx, companyId, actorId, 'payment_recorded', {
        paymentId: payment.id, amountCents: input.amountCents, method: input.method, paidAt: input.paidAt,
        before: { planCode: subscription.planCode, accessEndsAt: subscription.manualAccessEndsAt },
        after: { planCode: input.planCode, accessEndsAt: input.accessEndsAt },
      })
      return { paymentId: payment.id, replayed: false }
    })
  } catch (error: any) {
    if (error?.code === 'P2002') { const previous = await replay(); if (previous) return { paymentId: previous.id, replayed: true } }
    throw error
  }
}

export async function setPlatformAccess(companyId: number, input: z.infer<typeof accessInput>, actorId: number) {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM empresas WHERE id = ${companyId} FOR UPDATE`
    const company = await tx.empresa.findUnique({ where: { id: companyId }, select: { id: true, ownerId: true, isActive: true } })
    if (!company) throw new PlatformOperationError('Clínica não encontrada.', 404)
    if (!input.active && company.ownerId && isPlatformAdmin(company.ownerId)) throw new PlatformOperationError('Não suspenda a clínica vinculada a uma conta interna SellClin por este painel.')
    if (company.isActive === input.active) return { changed: false }
    await tx.empresa.update({ where: { id: companyId }, data: { isActive: input.active }, select: { id: true } })
    await contractEvent(tx, companyId, actorId, input.active ? 'reactivated' : 'suspended', { reason: input.reason })
    // Reactivation preserves the due date. An expired subscription is still expired.
    return { changed: true }
  })
}
