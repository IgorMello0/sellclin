import { formatInTimeZone } from 'date-fns-tz'
import { agendaAccess, agendaAccessSchema, allowedBotService, followUpPolicySchema, localClock, verifyPatientAgendaContext } from '../services/bot-agenda-access.js'
import { activeServiceWhere } from '../services/clinic-booking-rules.js'
import { Prisma } from '@prisma/client'
import { Router } from 'express'
import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { rateLimit } from 'express-rate-limit'
import { prisma } from '../prisma.js'
import { auth, requireCompanyOwner, requireModule } from '../middleware/auth.js'
import { createErrorResponse, createSuccessResponse, parsePagination } from '../utils/response.js'
import { generateBotDecision, BotProviderError, providerErrorMessage } from '../services/bot-provider.js'
import { prepareBotTurn } from '../services/bot-turn.js'
import { canCompanyAccessModule, getCompanyModuleEntitlements, OPERATIONAL_SUBSCRIPTION_STATUSES } from '../services/billing.js'
import { botConnectionReady, callBotWorkflow, validWorkflowUrl } from '../services/bot-n8n.js'
import { clinicBotSchema, effectiveBotConfig } from '../services/bot-clinic-settings.js'
import { botIdentity } from '../services/bot-identity.js'
import { flowSchema, flowTemplate, validateFlow } from '../services/bot-flow-definition.js'
import { availableBotSlots, botCatalog, botSpecialists } from '../services/bot-agenda.js'
import { defaultPeriods, loadBookingRules, ownerProvides, periodSchema } from '../services/clinic-booking-rules.js'
import { getAgendaSetup, saveAgendaRules } from './agenda-rules-handlers.js'

export const router = Router()
const hashAgendaToken = (token: string) => createHash('sha256').update(token).digest('hex')
const agendaLimit = rateLimit({ windowMs: 60000, limit: 120, standardHeaders: 'draft-8', legacyHeaders: false })
const agendaQuery = z.object({
  serviceId: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().positive().max(2147483647)),
  specialistId: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().positive().max(2147483647)).optional(),
  date: z.string().date(),
  period: periodSchema.optional(),
}).strict()

const externalAgenda = async (req: import('express').Request, res: import('express').Response) => {
  res.set('Cache-Control', 'no-store')
  const token = /^Bearer (sca_[A-Za-z0-9_-]{43})$/i.exec(req.get('Authorization') || '')?.[1]
  const stored = token ? await prisma.botConfiguracao.findUnique({
    where: { agendaTokenHash: hashAgendaToken(token) },
    select: { agentId: true, agendaAccess: true, executionMode: true, contractVersion: true, bookingEnabled: true, timezone: true, workingDays: true,
      agent: { select: { companyId: true, isActive: true, company: { select: { isActive: true } } } } },
  }) : null
  if (stored?.executionMode !== 'n8n' || !stored.agent.company.isActive) {
    res.status(401).json(createErrorResponse('Token de agenda inválido.', 401))
    return null
  }
  const companyId = stored.agent.companyId
  const [config, entitlements] = await Promise.all([effectiveBotConfig(companyId, stored), getCompanyModuleEntitlements(companyId)])
  if (!config.bookingEnabled || !OPERATIONAL_SUBSCRIPTION_STATUSES.has(entitlements.subscriptionStatus)
    || !entitlements.moduleCodes.has('agendamentos') || !entitlements.moduleCodes.has('conversas')) {
    res.status(403).json(createErrorResponse('Consulta de agenda indisponível para esta clínica.', 403))
    return null
  }
  return { config, companyId, agentId: stored.agentId, agentActive: stored.agent.isActive }
}

router.get('/agenda/disponibilidade', agendaLimit, async (req, res) => {
  const access = await externalAgenda(req, res)
  if (!access) return
  const query = agendaQuery.safeParse(req.query)
  if (!query.success) return res.status(400).json(createErrorResponse('Informe serviceId, date (AAAA-MM-DD) e, se necessário, specialistId e period.', 400))
  const { serviceId, date, specialistId, period } = query.data
  const slots = await availableBotSlots(access.companyId, serviceId, date, access.config, prisma, new Date(), specialistId ?? null, period)
  return res.json(createSuccessResponse(slots.map(({ start, end, label }) => ({ start, end, label }))))
})

router.get('/v2/agenda/catalogo', agendaLimit, async (req, res) => {
  const access = await externalAgenda(req, res)
  if (!access) return
  const { config, companyId } = access
  const [catalog, specialists, rules, company] = await Promise.all([
    botCatalog(companyId), botSpecialists(companyId), loadBookingRules(prisma, companyId),
    prisma.empresa.findUnique({ where: { id: companyId }, select: { openHour: true, closeHour: true } }),
  ])
  const services = catalog.filter((service: { id: number }) => allowedBotService(config, service.id)).map((service: { id: number; professionalId: number }) => {
    const rule = rules?.services.find(item => item.serviceId === service.id)
    return { ...service, ...(rules && ownerProvides(rules, service.professionalId, service.id) ? { ownerAvailable: true } : {}), specialistIds: rule?.specialistIds.filter(id => specialists.some((s: { id: number }) => s.id === id)) || [],
      hours: rule?.hours ?? null, eligibility: rule?.eligibility ?? null, modalities: rule?.modalities ?? null, depositRequired: rule?.depositRequired ?? null }
  })
  const roster = specialists.map((s: { id: number; name: string }) => ({
    ...s, hours: rules?.specialists.find(member => member.specialistId === s.id)?.hours ?? null,
  }))
  return res.json(createSuccessResponse({ services, specialists: roster, hours: company, timezone: rules?.timezone || config.timezone,
    periods: rules?.periods || defaultPeriods, workingDays: rules?.ownerSchedule && !specialists.length ? rules.ownerSchedule.days : config.workingDays || [1, 2, 3, 4, 5], holidays: rules?.holidays || [] }))
})

const rangeQuery = agendaQuery.extend({ through: z.string().date().optional(), fromTime: localClock.optional() })
router.get('/v2/agenda/disponibilidade', agendaLimit, async (req, res) => {
  const access = await externalAgenda(req, res)
  if (!access) return
  const query = rangeQuery.safeParse(req.query)
  if (!query.success) return res.status(400).json(createErrorResponse('Parâmetros de disponibilidade inválidos.', 400))
  const { date, through, serviceId, period, specialistId, fromTime } = query.data
  const days = (+new Date(through || date) - +new Date(date)) / 86400000 + 1
  if (days < 1 || days > 7) return res.status(400).json(createErrorResponse('Informe um intervalo de até sete dias consecutivos.', 400))
  const { config, companyId } = access
  if (!allowedBotService(config, serviceId)) return res.status(404).json(createErrorResponse('Serviço indisponível.', 404))
  const timezone = (await loadBookingRules(prisma, companyId))?.timezone || config.timezone || 'America/Sao_Paulo'
  const now = new Date()
  const dates = Array.from({ length: days }, (_, index) => new Date(+new Date(date) + index * 86400000).toISOString().slice(0, 10))
  const rows = await Promise.all(dates.map(async (day) => (await availableBotSlots(companyId, serviceId, day, config, prisma, now, specialistId ?? null, period, undefined, fromTime))
    .map(slot => ({ ...slot, startLocal: formatInTimeZone(new Date(slot.start), timezone, "yyyy-MM-dd'T'HH:mm:ssXXX"),
      endLocal: formatInTimeZone(new Date(slot.end), timezone, "yyyy-MM-dd'T'HH:mm:ssXXX") }))))
  return res.json(createSuccessResponse({ timezone, days: dates.map((day, index) => ({ date: day, slots: rows[index] })) }))
})

const patientAgendaQuery = z.object({ appointmentId: agendaQuery.shape.serviceId.optional() }).strict()
router.get('/v2/agenda/agendamentos', agendaLimit, async (req, res) => {
  const access = await externalAgenda(req, res)
  if (!access) return
  if (!access.agentActive || access.config.contractVersion !== '2.0' || !agendaAccess(access.config).patientRead) return res.status(403).json(createErrorResponse('Consulta do paciente desabilitada.', 403))
  const context = verifyPatientAgendaContext(req.get('X-SellClin-Patient-Context') || '', access.companyId, access.agentId)
  if (!context) return res.status(403).json(createErrorResponse('Contexto de paciente inválido ou expirado.', 403))
  const query = patientAgendaQuery.safeParse(req.query)
  if (!query.success) return res.status(400).json(createErrorResponse('Parâmetros de agendamento inválidos.', 400))
  const { companyId } = access
  const conversation = await prisma.conversa.findFirst({ where: { id: context.conversationId, companyId,
    OR: [{ agentId: null }, { agentId: access.agentId }] }, select: { clientId: true, leadId: true, botSession: { select: { paused: true } } } })
  if (!conversation || conversation.botSession?.paused) return res.status(403).json(createErrorResponse('Conversa indisponível.', 403))
  const patient = [...(conversation.clientId ? [{ clientId: conversation.clientId }] : []), ...(conversation.leadId ? [{ leadId: conversation.leadId }] : [])]
  const allowedServiceIds = agendaAccess(access.config).serviceIds
  const appointments = patient.length ? await prisma.appointment.findMany({
    where: { companyId, OR: patient, ...(query.data.appointmentId ? { id: query.data.appointmentId } : {}),
      ...(allowedServiceIds ? { serviceId: { in: allowedServiceIds } } : {}) },
    select: { id: true, status: true, startTime: true, endTime: true, serviceId: true, especialistaId: true, service: { select: { name: true } }, especialista: { select: { name: true } } },
    orderBy: [{ startTime: 'desc' }, { id: 'desc' }], take: 20,
  }) : []
  if (query.data.appointmentId && !appointments.length) return res.status(404).json(createErrorResponse('Agendamento não encontrado.', 404))
  const timezone = (await loadBookingRules(prisma, companyId))?.timezone || access.config.timezone || 'America/Sao_Paulo'
  const tasks = appointments.length ? await prisma.task.findMany({ where: { companyId, integrationKey: { in: appointments.map(a => `bot-appointment:${a.id}`) } },
    select: { integrationKey: true, status: true, dueDate: true } }) : []
  const reminders = query.data.appointmentId && appointments.length ? await prisma.botIntegrationEvent.findMany({
    where: { companyId, agentId: access.agentId, eventId: { startsWith: `appointment.reminder_due:${query.data.appointmentId}:` } },
    orderBy: { nextAttemptAt: 'desc' }, take: 12, select: { eventId: true, deliveredAt: true, failedAt: true, deliveryOutcome: true },
  }) : []
  return res.json(createSuccessResponse({ timezone, appointments: appointments.map(a => ({
    id: a.id, status: a.status, start: a.startTime.toISOString(), end: a.endTime.toISOString(), serviceId: a.serviceId,
    service: a.service?.name || null, specialistId: a.especialistaId, specialist: a.especialista?.name || null,
    task: tasks.filter(t => t.integrationKey === `bot-appointment:${a.id}`).map(({ status, dueDate }) => ({ status, dueDate }))[0] ?? null,
  })), ...(query.data.appointmentId ? { reminders: reminders.map(r => ({
    type: r.eventId.split(':')[2], status: r.deliveryOutcome || (r.failedAt ? 'failed' : r.deliveredAt ? 'sent' : 'pending'),
  })) } : {}) }))
})


router.use(auth(), requireModule('conversas'))
const manage = requireCompanyOwner()
const aiLimit = rateLimit({ windowMs: 60000, limit: 12, standardHeaders: 'draft-8', legacyHeaders: false,
  keyGenerator: req => `bot:${req.user?.companyId || req.user?.id}`, message: createErrorResponse('Limite de testes atingido. Tente novamente em um minuto.', 429) })
const agentSchema = z.object({ name: z.string().trim().min(1).max(120), basePrompt: z.string().trim().min(1).max(20000), temperature: z.number().min(0).max(2).default(0.7), mode: z.string().max(40).nullable().optional() })
const configSchema = z.object({ provider: z.enum(['openai', 'anthropic']).default('openai'), model: z.string().trim().max(150).default(''), apiKey: z.string().trim().max(1000).optional(), removeKey: z.boolean().optional(),
  flowDefinition: flowSchema.nullable().optional(),
  executionMode: z.enum(['native', 'n8n']).default('native'), n8nWebhookUrl: z.string().max(2000).optional(), n8nSecret: z.string().trim().max(1000).optional(), removeN8nSecret: z.boolean().optional(), n8nTimeoutSeconds: z.number().int().min(5).max(120).default(60),
  contractVersion: z.enum(['1.0', '2.0']).optional(), externalKnowledge: z.boolean().optional(), eventIncludePhone: z.boolean().optional(),
  agendaAccess: agendaAccessSchema.optional(), appointmentFollowUp: followUpPolicySchema.nullable().optional(),
  eventWebhookUrl: z.string().trim().max(2000).refine(url => !url || validWorkflowUrl(url)).optional(),
  eventWebhookSecret: z.string().trim().max(1000).regex(/^[\x21-\x7E]*$/).optional(), removeEventWebhook: z.boolean().optional(),
  knowledge: z.string().max(40000).default(''), maxResponses: z.number().int().min(1).max(100).default(10), dailyLimit: z.number().int().min(1).max(10000).default(200),
  qualificationFields: z.array(z.string().trim().min(1).max(60)).max(12).default(['nome', 'email', 'interesse']), handoffTerms: z.array(z.string().trim().min(1).max(100)).max(30).default([]),
  qualifyEnabled: z.boolean().default(true), bookingEnabled: z.boolean().default(true), timezone: z.string().refine(v => { try { new Intl.DateTimeFormat('pt-BR', { timeZone: v }); return true } catch { return false } }).default('America/Sao_Paulo'),
  workingDays: z.array(z.number().int().min(0).max(6)).min(1).max(7).default([1, 2, 3, 4, 5]),
}).refine(c => c.executionMode === 'n8n' ? validWorkflowUrl(c.n8nWebhookUrl || '') : Boolean(c.model || c.flowDefinition), 'Confira a conexão do bot')
const historySchema = z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(4000) })).max(16)
const clinic = (req: any) => Number(req.user?.companyId) || -1
const safeConfig = (c: any) => c ? { provider: c.provider, model: c.model, knowledge: c.knowledge, maxResponses: c.maxResponses, dailyLimit: c.dailyLimit,
  flowDefinition: c.flowDefinition || null, sharedSettings: Boolean(c.sharedSettings),
  executionMode: c.executionMode || 'native', n8nWebhookUrl: c.n8nWebhookUrl || '', hasN8nSecret: Boolean(c.n8nSecret), n8nTimeoutSeconds: c.n8nTimeoutSeconds || 60,
  hasAgendaToken: Boolean(c.agendaTokenHash),
  contractVersion: c.contractVersion || '1.0', externalKnowledge: Boolean(c.externalKnowledge),
  agendaAccess: c.agendaAccess || {}, appointmentFollowUp: c.appointmentFollowUp || null,
  eventWebhookUrl: c.eventWebhookUrl || '', hasEventWebhookSecret: Boolean(c.eventWebhookSecret), eventIncludePhone: Boolean(c.eventIncludePhone),
  qualificationFields: c.qualificationFields || ['nome', 'email', 'interesse'], handoffTerms: c.handoffTerms || [], qualifyEnabled: c.qualifyEnabled, bookingEnabled: c.bookingEnabled,
  timezone: c.timezone, workingDays: c.workingDays || [1, 2, 3, 4, 5], hasApiKey: Boolean(c.apiKey), verifiedAt: c.verifiedAt, playgroundAt: c.playgroundAt } : null
// Static routes precede /:id so settings can be configured before the first flow.
router.get('/agenda/regras', manage, requireModule('agendamentos'), async (req, res) => {
  res.json(createSuccessResponse(await loadBookingRules(prisma, clinic(req))))
})
router.get('/agenda/configuracao', manage, requireModule('agendamentos'), getAgendaSetup)
router.put('/agenda/conversas/:conversationId/follow-up', manage, requireModule('agendamentos'), async (req, res) => {
  const id = agendaQuery.shape.serviceId.safeParse(req.params.conversationId)
  const body = z.object({ allowed: z.boolean() }).strict().safeParse(req.body)
  if (!id.success || !body.success) return res.status(400).json(createErrorResponse('Informe a conversa e a preferência de contato.', 400))
  const companyId = clinic(req)
  const changed = await prisma.$transaction(async tx => {
    const updated = await tx.conversa.updateMany({ where: { id: id.data, companyId }, data: { appointmentFollowUpAllowed: body.data.allowed } })
    if (updated.count) await tx.conversationEvent.create({ data: {
      conversationId: id.data, type: 'appointment_follow_up_preference', actorProfessionalId: req.user!.id, metadata: { allowed: body.data.allowed },
    } })
    return updated.count
  })
  if (!changed) return res.status(404).json(createErrorResponse('Conversa não encontrada.', 404))
  return res.json(createSuccessResponse(body.data))
})
router.put('/agenda/regras', manage, requireModule('agendamentos'), saveAgendaRules)
router.get('/settings', manage, async (req, res) => {
  const row = await prisma.botClinicSettings.findUnique({ where: { companyId: clinic(req) } })
  res.json(createSuccessResponse({ ...clinicBotSchema.parse(row?.settings || {}), hasApiKey: Boolean(row?.apiKey), verifiedAt: row?.verifiedAt || null, configured: Boolean(row) }))
})
router.put('/settings', manage, async (req, res) => {
  const parsed = clinicBotSchema.extend({ apiKey: z.string().trim().max(1000).optional(), removeKey: z.boolean().optional() }).safeParse(req.body)
  if (!parsed.success) return res.status(400).json(createErrorResponse('Confira os campos da configuração de atendimento.', 400))
  const { apiKey, removeKey, ...settings } = parsed.data
  await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM empresas WHERE id = ${clinic(req)} FOR UPDATE`
    const previous = await tx.botClinicSettings.findUnique({ where: { companyId: clinic(req) } })
    const old = previous?.settings as any
    const key = removeKey || (old && old.provider !== settings.provider && !apiKey) ? null : apiKey || previous?.apiKey || null
    await tx.botClinicSettings.upsert({ where: { companyId: clinic(req) }, create: { companyId: clinic(req), settings, apiKey: key }, update: { settings, apiKey: key, verifiedAt: null } })
    // In-flight runs recheck the agent version before performing any side effect.
    const agents = await tx.agenteIa.findMany({ where: { companyId: clinic(req) }, select: { id: true } })
    await tx.botConfiguracao.updateMany({ where: { agentId: { in: agents.map(a => a.id) } }, data: { verifiedAt: null, playgroundAt: null } })
    await tx.agenteIa.updateMany({ where: { companyId: clinic(req) }, data: { isActive: false, updatedAt: new Date() } })
  })
  res.json(createSuccessResponse({ saved: true }))
})
router.post('/settings/test-key', manage, aiLimit, async (req, res) => {
  const row = await prisma.botClinicSettings.findUnique({ where: { companyId: clinic(req) } })
  const settings = clinicBotSchema.parse(row?.settings || {})
  if (!row?.apiKey || !settings.model) return res.status(409).json(createErrorResponse('Salve a chave e o modelo primeiro.', 409))
  try {
    await generateBotDecision({ ...settings, provider: settings.provider!, model: settings.model!, apiKey: row.apiKey, prompt: 'Teste de conexão', knowledge: '' }, [{ role: 'user', content: 'Olá' }])
    const updated = await prisma.botClinicSettings.updateMany({ where: { companyId: clinic(req), updatedAt: row.updatedAt }, data: { verifiedAt: new Date() } })
    if (!updated.count) return res.status(409).json(createErrorResponse('As configurações mudaram durante o teste. Teste novamente.', 409))
    res.json(createSuccessResponse({ verified: true }))
  } catch (error) { res.status(502).json({ success: false, error: { code: 502, message: providerErrorMessage(error instanceof BotProviderError ? error.code : '') } }) }
})
router.param('id', async (req, res, next, value) => {
  if (!Number.isSafeInteger(Number(value)) || Number(value) <= 0) return res.status(404).json(createErrorResponse('Bot não encontrado', 404))
  const agent = await prisma.agenteIa.findFirst({ where: { id: Number(value), companyId: clinic(req) } })
  if (!agent) return res.status(404).json(createErrorResponse('Bot não encontrado', 404))
  res.locals.bot = agent; next()
})
router.get('/', async (req, res) => {
  const { skip, take, page, pageSize } = parsePagination(req.query)
  const where = { companyId: clinic(req) }
  const [items, total] = await Promise.all([prisma.agenteIa.findMany({ skip, take, where, orderBy: { updatedAt: 'desc' } }), prisma.agenteIa.count({ where })])
  res.json(createSuccessResponse(items, { page, pageSize, total }))
})
router.get('/:id', (req, res) => { res.json(createSuccessResponse(res.locals.bot)) })
router.post('/', manage, async (req, res) => {
  const parsed = agentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json(createErrorResponse('Informe nome e instruções válidos.', 400))
  const item = await prisma.$transaction(async tx => {
    const agent = await tx.agenteIa.create({ data: { ...parsed.data, name: parsed.data.name!, basePrompt: parsed.data.basePrompt!, companyId: clinic(req), isActive: false } })
    await tx.botConfiguracao.create({ data: { agentId: agent.id, flowDefinition: flowTemplate(String(req.body.template || 'blank')) } })
    return agent
  })
  res.status(201).json(createSuccessResponse(item))
})
router.put('/:id', manage, async (req, res) => {
  if (req.body.isActive === true) return res.status(409).json(createErrorResponse('Teste e ative o bot pela ação Ativar.', 409))
  const parsed = agentSchema.safeParse({ ...res.locals.bot, ...req.body })
  if (!parsed.success) return res.status(400).json(createErrorResponse('Informe nome e instruções válidos.', 400))
  const updated = await prisma.$transaction(async tx => {
    const item = await tx.agenteIa.update({ where: { id: res.locals.bot.id }, data: { ...parsed.data, isActive: false } })
    if (req.body.basePrompt !== undefined) await tx.botConfiguracao.updateMany({ where: { agentId: item.id }, data: { playgroundAt: null } })
    return item
  })
  res.json(createSuccessResponse(updated))
})
function testWorkflowConnection(config: any, agent: { id: number; name: string }, companyId: number) {
  return callBotWorkflow(config, { mode: 'connection_test', bot: { name: agent.name, instructions: 'Teste de conexão', knowledge: '' }, ...botIdentity(companyId, agent.id, 'connection_test'), message: { text: 'Olá' }, history: [], state: {}, services: [], specialists: [], capabilities: { qualification: false, booking: false, handoff: true } })
}

router.post('/:id/ativar', manage, aiLimit, async (req, res) => {
  if (req.body?.approveCosts !== true) return res.status(400).json(createErrorResponse('Confirme o provedor, o custo da sua chave e as respostas do Playground.', 400))
  const readiness: any[] = await prisma.$queryRaw`SELECT EXISTS(SELECT 1 FROM pg_indexes WHERE indexname = 'agentes_ia_um_ativo_por_clinica') AND EXISTS(SELECT 1 FROM pg_trigger WHERE tgname = 'sellclin_bot_message_received' AND NOT tgisinternal) AS ready`
  if (!readiness[0]?.ready) return res.status(503).json({ success: false, error: { code: 503, reason: 'bot_schema_missing', message: 'A atualização do banco do atendimento está incompleta. Aplique as migrações dos bots e reinicie o serviço antes de ativar.' } })
  const companyId = clinic(req)
  const agentId = res.locals.bot.id
  const automatic = req.body.validateAutomatically === true
  let validated: { updatedAt: Date; verifiedAt: Date; playgroundAt: Date } | undefined
  if (automatic) {
    const company = await prisma.empresa.findUnique({ where: { id: companyId }, select: { whatsappProvider: true } })
    if (!['meta', 'uazapi'].includes(company?.whatsappProvider || '')) {
      return res.status(409).json(createErrorResponse('Conecte o WhatsApp da clínica para ativar a assistente.', 409))
    }
    const config = await effectiveBotConfig(companyId, await prisma.botConfiguracao.findUnique({ where: { agentId } }))
    if (!botConnectionReady(config) || config.executionMode !== 'n8n') {
      return res.status(409).json(createErrorResponse('A equipe responsável precisa conectar a assistente da clínica.', 409))
    }
    if (!config.verifiedAt || !config.playgroundAt) {
      const { updatedAt, verifiedAt, playgroundAt } = config
      try {
        if (!verifiedAt) await testWorkflowConnection(config, res.locals.bot, companyId)
        if (!playgroundAt) {
          const [booking, qualification] = await Promise.all([
            config.bookingEnabled && canCompanyAccessModule(companyId, 'agendamentos'),
            config.qualifyEnabled && canCompanyAccessModule(companyId, 'funnel'),
          ])
          await prepareBotTurn({
            agent: res.locals.bot, config: { ...config, bookingEnabled: Boolean(booking && booking.hasAccess), qualifyEnabled: Boolean(qualification && qualification.hasAccess) },
            companyId, mode: 'playground', message: 'Olá', history: [], state: {}, responseCount: 0,
          })
        }
        const now = new Date()
        validated = { updatedAt, verifiedAt: verifiedAt ?? now, playgroundAt: playgroundAt ?? now }
      } catch (error) {
        return res.status(502).json({ success: false, error: { code: 502, reason: error instanceof BotProviderError ? error.code : 'provider_error', message: providerErrorMessage(error instanceof BotProviderError ? error.code : '') } })
      }
    }
  }
  const result = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM empresas WHERE id = ${companyId} FOR UPDATE`
    const agent = await tx.agenteIa.findFirst({ where: { id: agentId, companyId }, include: { configuracao: true } })
    const config = await effectiveBotConfig(companyId, agent?.configuracao, tx)
    if (!agent || !botConnectionReady(config) || (automatic && config.executionMode !== 'n8n')) return null
    const company = await tx.empresa.findUnique({ where: { id: companyId }, select: { whatsappProvider: true } })
    if (!['meta', 'uazapi'].includes(company?.whatsappProvider || '')) return null
    if (validated) {
      const { updatedAt, verifiedAt, playgroundAt } = validated
      const saved = await tx.botConfiguracao.updateMany({ where: { agentId, updatedAt }, data: { verifiedAt, playgroundAt } })
      if (!saved.count) return null
    } else if (!config.verifiedAt || !config.playgroundAt) return null
    if (agent.isActive) {
      const { configuracao: _configuracao, ...publicAgent } = agent
      return publicAgent
    }
    await tx.agenteIa.updateMany({ where: { companyId, isActive: true }, data: { isActive: false } })
    return tx.agenteIa.update({ where: { id: agentId }, data: { isActive: true, activatedAt: new Date() } })
  })
  if (!result) return res.status(409).json(createErrorResponse(automatic ? 'A configuração mudou durante a ativação. Atualize a página e tente novamente.' : 'Configure o WhatsApp da clínica com Meta ou Uazapi, valide a conexão e conclua um teste de conversa antes de ativar.', 409))
  res.json(createSuccessResponse(result))
})
router.post('/:id/duplicate', manage, async (req, res) => {
  const original = res.locals.bot
  const copy = await prisma.$transaction(async tx => {
    const item = await tx.agenteIa.create({ data: { companyId: clinic(req), name: `${original.name.slice(0, 110)} (cópia)`, basePrompt: original.basePrompt, temperature: original.temperature, mode: original.mode, isActive: false } })
    const config = await tx.botConfiguracao.findUnique({ where: { agentId: original.id } })
    if (config) {
      const { agentId, updatedAt, verifiedAt, playgroundAt, qualificationFields, handoffTerms, workingDays, agendaTokenHash: _agendaTokenHash, eventWebhookSecret: _eventSecret, eventWebhookUrl: _eventUrl, eventIncludePhone: _includePhone, externalKnowledge: _externalKnowledge, agendaAccess: _agendaAccess, appointmentFollowUp: _followUp, ...settings } = config
      await tx.botConfiguracao.create({ data: { ...settings, agentId: item.id, qualificationFields: qualificationFields || [], handoffTerms: handoffTerms || [], workingDays: workingDays || [1, 2, 3, 4, 5] } })
    }
    return item
  })
  res.status(201).json(createSuccessResponse(copy))
})
router.get('/:id/configuracao', manage, async (req, res) => {
  res.json(createSuccessResponse(safeConfig(await effectiveBotConfig(clinic(req), await prisma.botConfiguracao.findUnique({ where: { agentId: res.locals.bot.id } })))))
})
const operationSchema = z.object({
  name: agentSchema.shape.name,
  bookingEnabled: z.boolean(),
  serviceIds: agendaAccessSchema.shape.serviceIds,
  nativeSdrTask: z.boolean(),
  patientRead: z.boolean(),
  handoffTerms: configSchema.innerType().shape.handoffTerms,
  workingDays: configSchema.innerType().shape.workingDays.removeDefault().optional(),
  previousDay: localClock.nullable(),
  sameDay: localClock.nullable(),
  afterCompleted: localClock.nullable(),
}).strict()

router.patch('/:id/operacao', manage, async (req, res) => {
  const parsed = operationSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json(createErrorResponse('Confira o nome, os serviços, os horários e as frases informados.', 400))
  const companyId = clinic(req)
  const agentId = res.locals.bot.id
  const { name, bookingEnabled, serviceIds, nativeSdrTask, patientRead, handoffTerms, workingDays, ...times } = parsed.data
  const saved = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM empresas WHERE id = ${companyId} FOR UPDATE`
    await tx.$queryRaw`SELECT id FROM agentes_ia WHERE id = ${agentId} FOR UPDATE`
    const [previous, bot] = await Promise.all([
      tx.botConfiguracao.findUnique({ where: { agentId } }),
      tx.agenteIa.findFirst({ where: { id: agentId, companyId }, select: { name: true, isActive: true } }),
    ])
    if (!bot || previous?.executionMode !== 'n8n') return false
    const access = agendaAccess(previous)
    const nextServices = serviceIds ?? access.serviceIds ?? (!previous.bookingEnabled && bookingEnabled ? [] : undefined)
    if (serviceIds?.length && await tx.catalogItem.count({ where: { ...activeServiceWhere(companyId), id: { in: serviceIds } } }) !== new Set(serviceIds).size) return false
    const remindersReady = previous.contractVersion === '2.0' && previous.eventWebhookUrl && previous.eventWebhookSecret
    if (!remindersReady && Object.values(times).some(Boolean)) return false
    const followUp = followUpPolicySchema.parse(previous.appointmentFollowUp || {})
    await tx.botConfiguracao.update({ where: { agentId }, data: {
      bookingEnabled, handoffTerms,
      ...(workingDays ? { workingDays } : {}),
      agendaAccess: { ...access, ...(nextServices === undefined ? {} : { serviceIds: nextServices }), nativeSdrTask, patientRead },
      ...(remindersReady ? { appointmentFollowUp: { ...followUp, ...times } } : {}),
      ...(bot.isActive ? {} : { playgroundAt: null }),
    } })
    if (name !== bot.name) await tx.agenteIa.update({ where: { id: agentId }, data: { name } })
    return true
  })
  if (!saved) return res.status(400).json(createErrorResponse('Confira a conexão, os serviços ativos e a configuração dos lembretes.', 400))
  return res.json(createSuccessResponse({ name }))
})
router.post('/:id/agenda/token', manage, async (_req, res) => {
  res.set('Cache-Control', 'no-store')
  const token = `sca_${randomBytes(32).toString('base64url')}`
  const { count } = await prisma.botConfiguracao.updateMany({
    where: { agentId: res.locals.bot.id, executionMode: 'n8n' },
    data: { agendaTokenHash: hashAgendaToken(token) },
  })
  if (!count) return res.status(409).json(createErrorResponse('Salve a conexão n8n antes de gerar o token de agenda.', 409))
  return res.status(201).json(createSuccessResponse({ token }))
})
router.delete('/:id/agenda/token', manage, async (_req, res) => {
  await prisma.botConfiguracao.updateMany({ where: { agentId: res.locals.bot.id }, data: { agendaTokenHash: null } })
  return res.json(createSuccessResponse({ revoked: true }))
})
router.put('/:id/configuracao', manage, async (req, res) => {
  const parsed = configSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json(createErrorResponse('Confira modelo, limites, campos e fuso horário.', 400))
  const { apiKey, removeKey, n8nSecret, removeN8nSecret, eventWebhookSecret, eventWebhookUrl, removeEventWebhook, ...settings } = parsed.data
  const restrictions = settings.agendaAccess?.serviceIds
  if (restrictions && await prisma.catalogItem.count({ where: { ...activeServiceWhere(clinic(req)), id: { in: restrictions } } }) !== new Set(restrictions).size) {
    return res.status(400).json(createErrorResponse('Use somente serviços ativos da clínica.', 400))
  }
  const saved = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM empresas WHERE id = ${clinic(req)} FOR UPDATE`
    await tx.$queryRaw`SELECT id FROM agentes_ia WHERE id = ${res.locals.bot.id} FOR UPDATE`
    const previous = await tx.botConfiguracao.findUnique({ where: { agentId: res.locals.bot.id } })
    const version = settings.contractVersion ?? previous?.contractVersion ?? '1.0'
    const externalFeatures = settings.executionMode === 'n8n' && version === '2.0'
    const callbackUrl = externalFeatures && !removeEventWebhook ? (eventWebhookUrl ?? previous?.eventWebhookUrl) || null : null
    const callbackSecret = callbackUrl ? eventWebhookSecret || (callbackUrl === previous?.eventWebhookUrl ? previous?.eventWebhookSecret : null) : null
    const nextWorkflowSecret = removeN8nSecret ? null : n8nSecret || (settings.n8nWebhookUrl === previous?.n8nWebhookUrl ? previous?.n8nSecret : null)
    if (callbackUrl && (!callbackSecret || callbackSecret === nextWorkflowSecret || callbackUrl === settings.n8nWebhookUrl)) return false
    if (settings.appointmentFollowUp && !callbackUrl) return false
    const reset = Boolean(apiKey || removeKey || n8nSecret || removeN8nSecret || (previous?.executionMode || 'native') !== settings.executionMode || previous?.n8nWebhookUrl !== settings.n8nWebhookUrl || previous?.provider !== settings.provider || previous?.model !== settings.model || version !== (previous?.contractVersion || '1.0'))
    const keyChange = removeKey || previous && previous.provider !== settings.provider && !apiKey ? { apiKey: null } : apiKey ? { apiKey } : {}
    const workflowKey = removeN8nSecret ? { n8nSecret: null } : n8nSecret ? { n8nSecret } : previous?.n8nWebhookUrl !== settings.n8nWebhookUrl ? { n8nSecret: null } : {}
    // A flow cannot overwrite the clinic's shared credential or knowledge.
    const shared = await tx.botClinicSettings.findUnique({ where: { companyId: clinic(req) } })
    const data: any = { ...settings, ...keyChange, ...workflowKey, playgroundAt: null, ...(reset ? { verifiedAt: null } : {}) }
    data.contractVersion = version
    if (settings.appointmentFollowUp === null) data.appointmentFollowUp = Prisma.DbNull
    data.externalKnowledge = externalFeatures && Boolean(settings.externalKnowledge ?? previous?.externalKnowledge)
    data.eventWebhookUrl = callbackUrl
    data.eventIncludePhone = Boolean(callbackUrl && (settings.eventIncludePhone ?? previous?.eventIncludePhone))
    if (!callbackUrl || callbackSecret !== previous?.eventWebhookSecret) data.eventWebhookSecret = callbackSecret
    if (previous?.executionMode === 'n8n' && (settings.executionMode !== 'n8n' || settings.n8nWebhookUrl !== previous.n8nWebhookUrl)) data.agendaTokenHash = null
    if (shared) { for (const key of Object.keys(clinicBotSchema.shape)) delete data[key]; delete data.apiKey }
    if (data.flowDefinition === null) delete data.flowDefinition
    await tx.botConfiguracao.upsert({ where: { agentId: res.locals.bot.id }, create: { agentId: res.locals.bot.id, ...data }, update: data })
    await tx.agenteIa.update({ where: { id: res.locals.bot.id }, data: { isActive: false } })
    return true
  })
  if (!saved) return res.status(400).json(createErrorResponse('O webhook de confirmação precisa de uma URL e um token próprios. Informe o token ao mudar a URL.', 400))
  res.json(createSuccessResponse({ saved: true }))
})
router.post('/:id/test-key', manage, aiLimit, async (req, res) => {
  const config = await effectiveBotConfig(clinic(req), await prisma.botConfiguracao.findUnique({ where: { agentId: res.locals.bot.id } }))
  if (config?.executionMode !== 'n8n' && config?.flowDefinition && validateFlow(config.flowDefinition).length) return res.status(400).json(createErrorResponse(validateFlow(config.flowDefinition).join(' '), 400))
  if (!botConnectionReady(config)) return res.status(409).json(createErrorResponse('Salve a conexão e a credencial primeiro.', 409))
  try {
    const usage = config.executionMode === 'n8n'
      ? await testWorkflowConnection(config, res.locals.bot, clinic(req))
      : config.flowDefinition && !config.flowDefinition.nodes.some((n: any) => n.type === 'ai') ? { inputTokens: 0, outputTokens: 0 }
      : await generateBotDecision({ ...config, apiKey: config.apiKey, prompt: 'Teste de conexão', knowledge: '' }, [{ role: 'user', content: 'Olá' }])
    await prisma.botRun.create({ data: { companyId: res.locals.bot.companyId, agentId: config.agentId, executionMode: config.executionMode || 'native', httpStatus: 'httpStatus' in usage ? Number(usage.httpStatus) : undefined, mode: 'key_test', status: 'sent', inputTokens: usage.inputTokens, outputTokens: usage.outputTokens } })
    const result = await prisma.botConfiguracao.updateMany({ where: { agentId: config.agentId, updatedAt: config.updatedAt }, data: { verifiedAt: new Date() } })
    if (!result.count) return res.status(409).json(createErrorResponse('A configuração mudou durante o teste. Teste novamente.', 409))
    res.json(createSuccessResponse({ verified: true }))
  } catch (error) { res.status(502).json({ success: false, error: { code: 502, reason: error instanceof BotProviderError ? error.code : 'provider_error', message: providerErrorMessage(error instanceof BotProviderError ? error.code : '') } }) }
})
router.post('/:id/playground', manage, aiLimit, async (req, res) => {
  const message = z.string().trim().min(1).max(4000).safeParse(req.body.message)
  const history = historySchema.safeParse(req.body.history || [])
  if (!message.success || !history.success || JSON.stringify(req.body.state || {}).length > 16000) return res.status(400).json(createErrorResponse('Mensagem ou histórico inválido.', 400))
  const config = await effectiveBotConfig(clinic(req), await prisma.botConfiguracao.findUnique({ where: { agentId: res.locals.bot.id } }))
  if (!botConnectionReady(config) || !config.verifiedAt) return res.status(409).json(createErrorResponse('Salve a configuração e teste a conexão primeiro.', 409))
  if (config.bookingEnabled && !(await canCompanyAccessModule(clinic(req), 'agendamentos')).hasAccess) config.bookingEnabled = false
  if (config.qualifyEnabled && !(await canCompanyAccessModule(clinic(req), 'funnel')).hasAccess) config.qualifyEnabled = false
  const started = Date.now()
  try {
    const result = await prepareBotTurn({ agent: res.locals.bot, config, companyId: clinic(req), message: message.data, history: history.data.map(h => ({ role: h.role!, content: h.content! })), state: req.body.state || {}, responseCount: history.data.filter(h => h.role === 'assistant').length })
    if (result.confirmSlot) { result.reply = `[Simulação] Agendamento confirmado: ${result.confirmSlot.label}. Nenhum agendamento foi gravado.`; result.state = {} }
    await prisma.botRun.create({ data: { companyId: clinic(req), agentId: res.locals.bot.id, executionMode: config.executionMode || 'native', httpStatus: result.httpStatus, decisionAction: result.decisionAction, mode: 'playground', status: 'sent', inputTokens: result.inputTokens, outputTokens: result.outputTokens, durationMs: Date.now() - started, errorCode: result.handoff } })
    await prisma.botConfiguracao.updateMany({ where: { agentId: config.agentId, updatedAt: config.updatedAt }, data: { playgroundAt: new Date() } })
    res.json(createSuccessResponse({ reply: result.reply, messages: result.messages, state: result.state, handoff: result.handoff, collected: result.fields }))
  } catch (error) {
    await prisma.botRun.create({ data: { companyId: clinic(req), agentId: res.locals.bot.id, executionMode: config.executionMode || 'native', httpStatus: error instanceof BotProviderError ? error.httpStatus : undefined, mode: 'playground', status: 'failed', errorCode: error instanceof BotProviderError ? error.code : 'provider_error', durationMs: Date.now() - started } })
    res.status(502).json(createErrorResponse(providerErrorMessage(error instanceof BotProviderError ? error.code : ''), 502))
  }
})
router.get('/:id/agenda/diagnostico', manage, async (req, res) => {
  const where = { companyId: clinic(req), agentId: res.locals.bot.id }
  const [pending, failed, latest] = await Promise.all([
    prisma.botIntegrationEvent.count({ where: { ...where, deliveredAt: null, failedAt: null } }),
    prisma.botIntegrationEvent.count({ where: { ...where, failedAt: { not: null } } }),
    prisma.botIntegrationEvent.findMany({ where, take: 20, orderBy: { nextAttemptAt: 'desc' },
      select: { eventId: true, attempts: true, nextAttemptAt: true, deliveredAt: true, failedAt: true, deliveryOutcome: true } }),
  ])
  return res.json(createSuccessResponse({ pending, failed, latest }))
})
router.get('/:id/usage', manage, async (req, res) => {
  const where = { companyId: clinic(req), agentId: res.locals.bot.id, createdAt: { gte: new Date(Date.now() - 30 * 86400000) } }
  const [totals, runs] = await Promise.all([prisma.botRun.aggregate({ where, _count: true, _sum: { inputTokens: true, outputTokens: true } }), prisma.botRun.findMany({ where, orderBy: { id: 'desc' }, take: 50 })])
  res.json(createSuccessResponse({ totals, runs }))
})
router.delete('/:id', manage, async (_req, res) => {
  const id = res.locals.bot.id
  await prisma.$transaction(async tx => {
    await tx.agenteIa.update({ where: { id }, data: { isActive: false } })
    await tx.botRun.updateMany({ where: { agentId: id, status: 'pending' }, data: { status: 'skipped', errorCode: 'bot_deleted' } })
    await tx.conversa.updateMany({ where: { agentId: id }, data: { agentId: null } })
    await tx.agenteIa.delete({ where: { id } })
  })
  res.json(createSuccessResponse({ id }))
})
router.use((error: any, _req: any, res: any, _next: any) => {
  const schemaMissing = ['P2021', 'P2022'].includes(error?.code)
  if (schemaMissing) {
    console.error('[bots] Banco sem a estrutura necessária para atendimento automático:', error.code)
    return res.status(503).json({ success: false, error: { message: 'O atendimento automático ainda não está disponível. A equipe técnica precisa concluir a atualização do banco de dados.', code: 503, reason: 'bot_schema_missing' } })
  }
  console.error('[bots] Falha na operação:', error?.code || error?.name || 'unknown')
  res.status(500).json(createErrorResponse('Não foi possível concluir a operação.', 500))
})
