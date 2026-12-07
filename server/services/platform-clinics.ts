import { z } from 'zod'
import { prisma } from '../prisma.js'
import { ensureCompanyDefaults } from '../bootstrap/defaults.js'
import { sendOwnerFirstAccessEmail } from './email-verification.js'

const subscriptionInput = {
  planCode: z.enum(['start', 'pro', 'enterprise']),
  billingCycle: z.enum(['monthly', 'yearly']),
  accessEndsAt: z.string().datetime({ offset: true }).refine(value => new Date(value).getTime() > Date.now(), 'A validade deve estar no futuro.'),
}
export const manualClinicInput = z.object({
  companyName: z.string().trim().min(2).max(160),
  ownerName: z.string().trim().min(2).max(160),
  email: z.string().trim().email().max(254).transform(value => value.toLowerCase()),
  phone: z.string().trim().max(40).optional(),
  ...subscriptionInput,
}).strict()
export const manualRenewalInput = z.object(subscriptionInput).strict()

export class PlatformOperationError extends Error {
  constructor(message: string, public status = 409) { super(message) }
}

export async function createManualClinic(input: z.infer<typeof manualClinicInput>, actorId: number) {
  const created = await prisma.$transaction(async tx => {
    const [owner, member, pending] = await Promise.all([
      tx.professional.findUnique({ where: { email: input.email }, select: { id: true } }),
      tx.usuario.findUnique({ where: { email: input.email }, select: { id: true } }),
      tx.pendingSignup.findUnique({ where: { email: input.email }, select: { id: true } }),
    ])
    if (owner || member || pending) throw new PlatformOperationError('Este e-mail já possui conta ou cadastro em andamento. Não foi criada outra clínica.')
    const company = await tx.empresa.create({ data: { name: input.companyName, plan: input.planCode, isActive: true }, select: { id: true, name: true } })
    const professional = await tx.professional.create({ data: {
      name: input.ownerName, email: input.email, phone: input.phone || null,
      passwordHash: '', emailVerified: false, authProvider: 'local', companyId: company.id,
      companyName: company.name,
    }, select: { id: true, name: true, email: true } })
    await tx.empresa.update({ where: { id: company.id }, data: { ownerId: professional.id }, select: { id: true } })
    await ensureCompanyDefaults(tx, company.id, professional.id)
    await tx.companySubscription.update({ where: { companyId: company.id }, data: {
      planCode: input.planCode, billingCycle: input.billingCycle, accessSource: 'manual', status: 'active',
      manualAccessEndsAt: new Date(input.accessEndsAt), currentPeriodEndsAt: new Date(input.accessEndsAt),
    }, select: { id: true } })
    await tx.empresa.update({ where: { id: company.id }, data: { plan: input.planCode }, select: { id: true } })
    await tx.auditLog.create({ data: { userId: actorId, action: 'PLATFORM_CREATE_MANUAL_CLINIC', targetTable: 'empresas', targetId: company.id, timestamp: new Date() } })
    await tx.platformContractEvent.create({ data: { companyId: company.id, actorId, kind: 'created', data: {
      planCode: input.planCode, billingCycle: input.billingCycle, accessEndsAt: input.accessEndsAt,
    } } })
    return { company, owner: professional }
  }, { timeout: 30_000 })

  // Preserve a successfully created clinic if the provider fails. Resend is explicit.
  const emailSent = await deliverOwnerInvite(created.company.id, actorId).then(() => true).catch(() => false)
  return { id: created.company.id, email: created.owner.email, emailSent }
}

export async function deliverOwnerInvite(companyId: number, actorId: number) {
  const company = await prisma.empresa.findUnique({ where: { id: companyId }, select: {
    id: true, name: true, isActive: true,
    owner: { select: { id: true, companyId: true, name: true, email: true, emailVerified: true, passwordHash: true } },
  } })
  if (!company?.owner || !company.isActive || company.owner.companyId !== company.id) throw new PlatformOperationError('Clínica ou proprietário indisponível.', 404)
  if (company.owner.emailVerified || company.owner.passwordHash) throw new PlatformOperationError('O proprietário já possui uma senha. Use a recuperação de senha, se necessário.')
  await prisma.auditLog.create({ data: { userId: actorId, action: 'PLATFORM_SEND_FIRST_ACCESS', targetTable: 'empresas', targetId: company.id, timestamp: new Date() } })
  await sendOwnerFirstAccessEmail({ email: company.owner.email, name: company.owner.name, companyName: company.name, professionalId: company.owner.id })
  await prisma.platformContractEvent.create({ data: { companyId, actorId, kind: 'invite_sent', data: {} } })
}

export async function renewManualClinic(companyId: number, input: z.infer<typeof manualRenewalInput>, actorId: number) {
  await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM company_subscriptions WHERE company_id = ${companyId} FOR UPDATE`
    const subscription = await tx.companySubscription.findUnique({ where: { companyId } })
    if (!subscription || subscription.accessSource !== 'manual' || subscription.abacateSubscriptionId) {
      throw new PlatformOperationError('Esta assinatura não é manual. Altere-a pelo fluxo de cobrança correspondente.')
    }
    await tx.companySubscription.update({ where: { companyId }, data: {
      planCode: input.planCode, billingCycle: input.billingCycle, status: 'active',
      manualAccessEndsAt: new Date(input.accessEndsAt), currentPeriodEndsAt: new Date(input.accessEndsAt),
    }, select: { id: true } })
    await tx.empresa.update({ where: { id: companyId }, data: { plan: input.planCode }, select: { id: true } })
    await tx.auditLog.create({ data: { userId: actorId,
      action: `PLATFORM_RENEW_MANUAL:${input.planCode}:${input.accessEndsAt}`, targetTable: 'empresas', targetId: companyId, timestamp: new Date() } })
    await tx.platformContractEvent.create({ data: { companyId, actorId, kind: 'subscription_updated', data: {
      before: { planCode: subscription.planCode, billingCycle: subscription.billingCycle, accessEndsAt: subscription.manualAccessEndsAt?.toISOString() || null },
      after: input,
    } } })
  })
}
