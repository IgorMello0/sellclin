import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { prisma } from '../prisma.js'
import { createPlatformSession, isPlatformAdmin, requirePlatformAdmin } from '../middleware/platform-admin.js'
import { matchesLoginPassword } from '../services/password-policy.js'
import { createErrorResponse, createSuccessResponse } from '../utils/response.js'
import { getEffectiveSubscriptionStatus } from '../services/billing.js'
import type { Prisma } from '@prisma/client'
import { accessInput, paymentInput, profileInput, recordPlatformPayment, savePlatformProfile, setPlatformAccess } from '../services/platform-operations.js'
import { createManualClinic, deliverOwnerInvite, manualClinicInput, manualRenewalInput, PlatformOperationError, renewManualClinic } from '../services/platform-clinics.js'

export const router = Router()
router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next() })
router.post('/login', async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : ''
  try {
    const account = email ? await prisma.professional.findUnique({ where: { email }, select: { id: true, emailVerified: true, passwordHash: true } }) : null
    const valid = await matchesLoginPassword(req.body?.password, account?.passwordHash)
    if (!valid || !account?.emailVerified || !isPlatformAdmin(account.id)) return void res.status(401).json(createErrorResponse('Credenciais inválidas ou conta sem autorização interna.', 401))
    res.json(createSuccessResponse({ token: createPlatformSession(account) }))
  } catch { res.status(503).json(createErrorResponse('Não foi possível entrar.', 503)) }
})

router.use(requirePlatformAdmin)
router.get('/me', (_req, res) => { res.json(createSuccessResponse({ authorized: true })) })

function searchWhere(query: unknown): Prisma.EmpresaWhereInput {
  const search = String(query || '').trim().slice(0, 160)
  return search ? { OR: [
    { name: { contains: search, mode: 'insensitive' } },
    { owner: { email: { contains: search, mode: 'insensitive' } } },
  ] } : {}
}
function dueWhere(filter: string): Prisma.EmpresaWhereInput {
  if (filter === 'suspended') return { isActive: false }
  if (!['expired', 'expiring'].includes(filter)) return {}
  const now = new Date()
  const date = filter === 'expired' ? { lt: now } : { gte: now, lte: new Date(now.getTime() + 7 * 86400000) }
  return { isActive: true, subscription: { OR: [
    { accessSource: 'manual', manualAccessEndsAt: date },
    { accessSource: 'abacatepay', currentPeriodEndsAt: date },
    { status: 'trialing', trialEndsAt: date },
  ] } }
}
router.get('/clinics/summary', async (req, res) => {
  try {
    const base = searchWhere(req.query.search)
    const counts = await Promise.all(['all', 'expiring', 'expired', 'suspended'].map(filter => prisma.empresa.count({ where: { AND: [base, dueWhere(filter)] } })))
    res.json(createSuccessResponse({ all: counts[0], expiring: counts[1], expired: counts[2], suspended: counts[3] }))
  } catch { res.status(503).json(createErrorResponse('Não foi possível carregar os vencimentos.', 503)) }
})

router.get('/clinics', async (req, res) => {
  try {
    const page = Math.min(100000, Math.max(1, Math.floor(Number(req.query.page) || 1)))
    const filter = String(req.query.filter || 'all')
    if (!['all', 'expiring', 'expired', 'suspended'].includes(filter)) return void res.status(400).json(createErrorResponse('Filtro inválido.', 400))
    const where = { AND: [searchWhere(req.query.search), dueWhere(filter)] }
    const [companies, total] = await prisma.$transaction([
      prisma.empresa.findMany({ where, skip: (page - 1) * 20, take: 20, orderBy: { id: 'desc' }, select: {
        id: true, name: true, isActive: true, createdAt: true,
        platformProfile: { select: { priceCents: true, implementation: true, contactName: true, contactPhone: true, contactEmail: true } },
        owner: { select: { id: true, name: true, email: true, phone: true, emailVerified: true, passwordHash: true, companyId: true } },
        subscription: { select: { planCode: true, billingCycle: true, accessSource: true, status: true,
          trialEndsAt: true, manualAccessEndsAt: true, currentPeriodEndsAt: true, abacateSubscriptionId: true } },
      } }), prisma.empresa.count({ where }),
    ])
    const ownerIds = companies.filter(c => c.owner && !c.owner.passwordHash && !c.owner.emailVerified).map(c => c.owner!.id)
    const sharedPlans = await prisma.companySubscription.findMany({ where: {
      company: { ownerId: { in: companies.flatMap(c => c.owner ? [c.owner.id] : []) }, isActive: true },
      status: 'active', planCode: { in: ['pro', 'enterprise'] },
    }, include: { company: { select: { ownerId: true } } } })
    const tokens = ownerIds.length ? await prisma.emailVerificationToken.findMany({ where: {
      professionalId: { in: ownerIds }, type: 'owner_first_access', usedAt: null,
    }, select: { professionalId: true, expiresAt: true }, orderBy: { createdAt: 'desc' } }) : []
    res.json(createSuccessResponse(companies.map(company => {
      const { owner, subscription, ...data } = company
      const pending = Boolean(owner && !owner.passwordHash && !owner.emailVerified && owner.companyId === company.id)
      const invite = tokens.find(t => t.professionalId === owner?.id)
      const shared = company.isActive && sharedPlans.find(plan => plan.companyId !== company.id && plan.company.ownerId === owner?.id && getEffectiveSubscriptionStatus(plan) === 'active')
      return { ...data, owner: owner ? { name: owner.name, email: owner.email, phone: owner.phone } : null,
        activation: pending ? (invite ? (invite.expiresAt > new Date() ? 'pending' : 'expired') : 'not_sent') : (owner?.emailVerified ? 'active' : 'unverified'),
        inviteExpiresAt: pending ? invite?.expiresAt || null : null,
        subscription: subscription ? { planCode: subscription.planCode, billingCycle: subscription.billingCycle,
          accessSource: subscription.accessSource, status: !company.isActive ? 'suspended' : shared ? 'active' : getEffectiveSubscriptionStatus(subscription),
          coveredBySharedPlan: Boolean(shared),
          accessEndsAt: subscription.accessSource === 'manual' ? subscription.manualAccessEndsAt : subscription.currentPeriodEndsAt,
        } : null }
    }), { page, pageSize: 20, total }))
  } catch { res.status(503).json(createErrorResponse('Não foi possível consultar as clínicas.', 503)) }
})

function failure(res: any, error: any) {
  if (error instanceof PlatformOperationError) return res.status(error.status).json(createErrorResponse(error.message, error.status))
  if (error?.code === 'P2002' || error?.code === 'P2034') return res.status(409).json(createErrorResponse('Já existe um cadastro ou outra operação em andamento. Atualize a lista antes de tentar novamente.', 409))
  return res.status(503).json(createErrorResponse('Não foi possível concluir a operação.', 503))
}
const inviteLimit = rateLimit({ windowMs: 60_000, limit: 10, standardHeaders: true, legacyHeaders: false })
router.post('/clinics', inviteLimit, async (req, res) => {
  const input = manualClinicInput.safeParse(req.body)
  if (!input.success) return void res.status(400).json(createErrorResponse('Confira nome, e-mail, plano e uma validade futura.', 400))
  try { res.status(201).json(createSuccessResponse(await createManualClinic(input.data, res.locals.platformAdminId))) }
  catch (error) { failure(res, error) }
})
router.post('/clinics/:id/first-access', inviteLimit, async (req, res) => {
  const id = Number(req.params.id)
  if (!Number.isSafeInteger(id) || id < 1) return void res.status(400).json(createErrorResponse('Clínica inválida.', 400))
  try { await deliverOwnerInvite(id, res.locals.platformAdminId); res.json(createSuccessResponse({ emailSent: true })) }
  catch (error) { failure(res, error) }
})
router.patch('/clinics/:id/subscription', async (req, res) => {
  const id = Number(req.params.id)
  const input = manualRenewalInput.safeParse(req.body)
  if (!Number.isSafeInteger(id) || id < 1 || !input.success) return void res.status(400).json(createErrorResponse('Confira o plano e uma validade futura.', 400))
  try { await renewManualClinic(id, input.data, res.locals.platformAdminId); res.json(createSuccessResponse({ updated: true })) }
  catch (error) { failure(res, error) }
})

router.get('/clinics/:id', async (req, res) => {
  const id = Number(req.params.id)
  if (!Number.isSafeInteger(id) || id < 1) return void res.status(400).json(createErrorResponse('Clínica inválida.', 400))
  try {
    const company = await prisma.empresa.findUnique({ where: { id }, select: {
      id: true, name: true, isActive: true, createdAt: true,
      owner: { select: { name: true, email: true, phone: true } }, platformProfile: true,
      subscription: { select: { planCode: true, billingCycle: true, accessSource: true, manualAccessEndsAt: true } },
    } })
    if (!company) return void res.status(404).json(createErrorResponse('Clínica não encontrada.', 404))
    const page = Math.max(1, Math.floor(Number(req.query.page) || 1))
    const [payments, paymentsTotal, events, eventsTotal, legacy] = await Promise.all([
      prisma.platformPayment.findMany({ where: { companyId: id }, orderBy: { id: 'desc' }, skip: (page - 1) * 20, take: 20, include: { actor: { select: { name: true } } } }),
      prisma.platformPayment.count({ where: { companyId: id } }),
      prisma.platformContractEvent.findMany({ where: { companyId: id }, orderBy: { id: 'desc' }, skip: (page - 1) * 20, take: 20, include: { actor: { select: { name: true } } } }),
      prisma.platformContractEvent.count({ where: { companyId: id } }),
      prisma.auditLog.findMany({ where: { targetTable: 'empresas', targetId: id, action: { startsWith: 'PLATFORM_' } },
        select: { id: true, action: true, timestamp: true, user: { select: { name: true } } }, orderBy: { id: 'desc' }, take: 20 }),
    ])
    res.json(createSuccessResponse({ company, payments, events, legacy, page, paymentsTotal, eventsTotal }))
  } catch (error) { failure(res, error) }
})
router.put('/clinics/:id/profile', async (req, res) => {
  const id = Number(req.params.id), input = profileInput.safeParse(req.body)
  if (!Number.isSafeInteger(id) || id < 1 || !input.success) return void res.status(400).json(createErrorResponse('Confira os dados de contato e da contratação.', 400))
  try { res.json(createSuccessResponse(await savePlatformProfile(id, input.data, res.locals.platformAdminId))) } catch (error) { failure(res, error) }
})
router.post('/clinics/:id/payments', async (req, res) => {
  const id = Number(req.params.id), input = paymentInput.safeParse(req.body)
  if (!Number.isSafeInteger(id) || id < 1 || !input.success) return void res.status(400).json(createErrorResponse('Confira valor, data do pagamento e o novo período de acesso.', 400))
  try { res.json(createSuccessResponse(await recordPlatformPayment(id, input.data, res.locals.platformAdminId))) } catch (error) { failure(res, error) }
})
router.patch('/clinics/:id/access', async (req, res) => {
  const id = Number(req.params.id), input = accessInput.safeParse(req.body)
  if (!Number.isSafeInteger(id) || id < 1 || !input.success) return void res.status(400).json(createErrorResponse('Informe a ação e um motivo com pelo menos 5 caracteres.', 400))
  try { res.json(createSuccessResponse(await setPlatformAccess(id, input.data, res.locals.platformAdminId))) } catch (error) { failure(res, error) }
})
