import { createHash } from 'node:crypto'
import { prisma } from '../prisma.js'
import { validWorkflowUrl } from './bot-n8n.js'
import { integrationHttpClient } from './integration-http.js'
import { activeSpecialistWhere } from './clinic-booking-rules.js'
import { botIdentity } from './bot-identity.js'
import { deliverAppointmentFollowUp, scheduleAppointmentFollowUps } from './bot-follow-up.js'

const maxAttempts = 5
const leaseMs = 60_000
type EventConfig = { agentId?: number; executionMode?: string; contractVersion?: string; eventWebhookUrl?: string; eventWebhookSecret?: string; eventIncludePhone?: boolean; appointmentFollowUp?: unknown }
const enabled = (config: EventConfig) => config.executionMode === 'n8n' && config.contractVersion === '2.0' &&
  !!config.eventWebhookSecret && validWorkflowUrl(config.eventWebhookUrl || '')
const destinationHash = (config: EventConfig) => createHash('sha256').update(JSON.stringify([config.eventWebhookUrl, config.eventWebhookSecret, Boolean(config.eventIncludePhone)])).digest('hex')
const followUpDestinationHash = (config: EventConfig) => createHash('sha256').update(JSON.stringify([destinationHash(config), config.appointmentFollowUp])).digest('hex')

export async function enqueueAppointmentConfirmed(tx: any, conversation: any, appointment: any, config: EventConfig, timezone: string) {
  if (!config.agentId || !enabled(config)) return
  const companyId = conversation.companyId
  const { serviceId, professionalId, especialistaId, startTime, endTime } = appointment
  const [clinic, service, professional, specialist, client, lead] = await Promise.all([
    tx.empresa.findUnique({ where: { id: companyId }, select: { id: true, name: true } }),
    tx.catalogItem.findFirst({ where: { id: serviceId, companyId }, select: { id: true, name: true } }),
    tx.professional.findFirst({ where: { id: professionalId, OR: [{ companyId }, { ownedCompanies: { some: { id: companyId } } }] }, select: { id: true, name: true } }),
    especialistaId ? tx.usuario.findFirst({ where: { ...activeSpecialistWhere(companyId), id: especialistaId }, select: { id: true, name: true } }) : null,
    appointment.clientId ? tx.client.findFirst({ where: { id: appointment.clientId, companyId }, select: { name: true } }) : null,
    appointment.leadId ? tx.lead.findFirst({ where: { id: appointment.leadId, companyId }, select: { name: true } }) : null,
  ])
  const name = [client?.name, lead?.name, conversation.botSession?.state?.collected?.nome]
    .find(value => typeof value === 'string' && value.trim() && !/^(contato whatsapp|sem nome|cliente)$/i.test(value.trim()))?.trim().slice(0, 200)
  const phone = typeof conversation.phone === 'string' ? /^(\+?\d{8,15})(?:@s\.whatsapp\.net|@c\.us)?$/.exec(conversation.phone)?.[1] : undefined
  const eventId = `appointment.confirmed:${appointment.id}`
  const payload = {
    schemaVersion: '2.0', type: 'appointment.confirmed', eventId, occurredAt: new Date().toISOString(),
    appointmentId: appointment.id,
    appointment: { status: appointment.status, start: startTime.toISOString(), end: endTime.toISOString(), timezone, unit: clinic, service, professional, specialist },
    patient: { ...(name ? { name } : {}), ...(config.eventIncludePhone && phone ? { phone } : {}) },
    ...(config.appointmentFollowUp ? {
      memoryKey: `agent:${config.agentId}:${botIdentity(companyId, config.agentId, 'live', conversation.phone, conversation.id).conversation.memoryKey}`,
    } : {}),
    handoff: { reasonCode: 'appointment_confirmed', summary: 'Paciente confirmou o horário pelo atendimento automático.', nextStep: 'Acompanhar a avaliação agendada.' },
  }
  await tx.botIntegrationEvent.upsert({
    where: { eventId }, update: {}, create: { eventId, companyId, agentId: config.agentId, destinationHash: destinationHash(config), payload },
  })
}

export async function deliverBotIntegrationEvents(db: any = prisma, send = integrationHttpClient.fetch.bind(integrationHttpClient), now = new Date()) {
  const due = { deliveredAt: null, failedAt: null, nextAttemptAt: { lte: now } }
  await db.botIntegrationEvent.updateMany({ where: { ...due, attempts: { gte: maxAttempts }, sendingAt: { not: null } }, data: { failedAt: now, payload: {}, deliveryOutcome: 'uncertain' } })
  await db.botIntegrationEvent.updateMany({ where: { ...due, attempts: { gte: maxAttempts } }, data: { failedAt: now, payload: {} } })
  const events = await db.botIntegrationEvent.findMany({ where: { ...due, attempts: { lt: maxAttempts } }, orderBy: { nextAttemptAt: 'asc' }, take: 10 })
  await Promise.all(events.map(async (event: any) => {
    const attempt = event.attempts + 1
    const nextAttemptAt = new Date(+now + leaseMs)
    const claim = await db.botIntegrationEvent.updateMany({
      where: { ...due, eventId: event.eventId, attempts: event.attempts }, data: { attempts: attempt, nextAttemptAt },
    })
    if (!claim.count) return
    const finish = (data: object) => db.botIntegrationEvent.updateMany({ where: { eventId: event.eventId, attempts: attempt, nextAttemptAt, deliveredAt: null, failedAt: null }, data })
    let delivered = false
    let terminal = false
    try {
      const agent = await db.agenteIa.findFirst({ where: { id: event.agentId, companyId: event.companyId, company: { isActive: true } }, select: { configuracao: true } })
      const config = agent?.configuracao
      const reminder = event.payload?.type === 'appointment.reminder_due'
      const sameFollowUpConfig = (current: EventConfig) => !!current && enabled(current) && followUpDestinationHash(current) === event.destinationHash
      if (reminder && sameFollowUpConfig(config)) {
        const outcome = await deliverAppointmentFollowUp(event, config, db, async payload => {
          const response = await send(config.eventWebhookUrl, {
            method: 'POST', signal: AbortSignal.timeout(8000),
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.eventWebhookSecret}`,
              'Idempotency-Key': event.eventId, 'X-SellClin-Event-Id': event.eventId, 'X-SellClin-Schema-Version': '2.0' },
            body: JSON.stringify(payload),
          }, undefined, { publicOnly: true, maxResponseBytes: 8192, timeoutMs: 8000 })
          if (!response.ok) throw new Error('follow_up_workflow_unavailable')
          return response.json()
        }, sameFollowUpConfig)
        const finished = new Date()
        await finish({ ...(outcome === 'uncertain' ? { failedAt: finished } : { deliveredAt: finished }), payload: {}, deliveryOutcome: outcome })
        return
      }
      if (reminder || !config || !enabled(config) || destinationHash(config) !== event.destinationHash) {
        terminal = true
      } else {
        const response = await send(config.eventWebhookUrl, {
          method: 'POST',
          signal: AbortSignal.timeout(10_000),
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.eventWebhookSecret}`, 'Idempotency-Key': event.eventId, 'X-SellClin-Event-Id': event.eventId, 'X-SellClin-Schema-Version': '2.0' },
          body: JSON.stringify(event.payload),
        }, undefined, { publicOnly: true, maxResponseBytes: 16_384, timeoutMs: 10_000 })
        delivered = response.ok
        terminal = !delivered && response.status < 500 && ![408, 429].includes(response.status)
      }
    } catch {
      // Network failures are retried using the same idempotency key.
      if (event.payload?.type === 'appointment.reminder_due') {
        const current = await db.botIntegrationEvent.findUnique({ where: { eventId: event.eventId }, select: { sendingAt: true } })
        if (current?.sendingAt) {
          await finish({ failedAt: new Date(), deliveryOutcome: 'uncertain', payload: {} })
          return
        }
      }
    }
    const finishedAt = new Date()
    if (delivered) await finish({ deliveredAt: finishedAt, payload: {} })
    else if (terminal || attempt === maxAttempts) await finish({ failedAt: finishedAt, payload: {} })
    else await finish({ nextAttemptAt: new Date(+finishedAt + Math.min(900_000, 60_000 * 2 ** (attempt - 1))) })
  }))
}

let draining = false
export function startBotIntegrationWorker() {
  const tick = async () => {
    if (draining) return
    draining = true
    try { await deliverBotIntegrationEvents() }
    catch { console.warn('[bots] Não foi possível processar eventos de integração.') }
    finally { draining = false }
  }
  void tick()
  let scheduling = false
  const schedule = async () => {
    if (scheduling) return
    scheduling = true
    try {
      const agents = await prisma.agenteIa.findMany({ where: { isActive: true, company: { isActive: true, whatsappProvider: 'meta' },
        configuracao: { executionMode: 'n8n', contractVersion: '2.0', eventWebhookUrl: { not: null } } },
        select: { id: true, companyId: true, configuracao: true } })
      const now = new Date()
      for (const agent of agents) {
        const config = agent.configuracao
        if (config?.appointmentFollowUp && enabled(config)) await scheduleAppointmentFollowUps(prisma, agent, followUpDestinationHash(config), now)
      }
    } catch { console.warn('[bots] Não foi possível agendar acompanhamentos.') }
    finally { scheduling = false }
  }
  void schedule()
  setInterval(() => { void schedule() }, 60_000).unref()
  return setInterval(() => { void tick() }, 5000).unref()
}
