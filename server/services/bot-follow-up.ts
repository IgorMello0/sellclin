import { formatInTimeZone } from 'date-fns-tz'
import { z } from 'zod'
import { canCompanyAccessModule } from './billing.js'
import { botIdentity } from './bot-identity.js'
import { followUpPolicySchema } from './bot-agenda-access.js'
import { allowedBotService } from './bot-agenda-access.js'
import { loadBookingRules, localTime } from './clinic-booking-rules.js'
import { needsHuman, signalsEmergency } from './bot-policy.js'
import { sendBotWhatsApp } from './bot-whatsapp.js'
import { sendMetaTemplateMessage } from './whatsapp-messages.js'
import { getApprovedWhatsAppTemplate } from './whatsapp-templates.js'
import { lockAppointmentResource } from './appointment-booking.js'
import { prisma } from '../prisma.js'

export const followUpDecision = z.discriminatedUnion('action', [
  z.object({ action: z.literal('skip') }).strict(),
  z.object({ action: z.literal('send'), reply: z.string().trim().min(1).max(1000) }).strict(),
])
export const reminderKind = z.enum(['previousDay', 'sameDay', 'afterCompleted'])
export type ReminderKind = z.infer<typeof reminderKind>
const appointmentSnapshot = z.object({
  schemaVersion: z.literal('2.0'), type: z.literal('appointment.reminder_due'),
  appointmentId: z.number().int().positive(), start: z.string().datetime(), end: z.string().datetime(),
  kind: reminderKind, dueAt: z.string().datetime(), timezone: z.string(),
}).strict()
const pol = (config: any) => followUpPolicySchema.parse(config?.appointmentFollowUp || {})
const activeAppointment = (status: string) => ['agendado', 'confirmado'].includes(status)

export function followUpDue(kind: ReminderKind, appointment: { startTime: Date; endTime: Date; status: string }, clock: string | null, zone: string) {
  if (!clock || (kind === 'afterCompleted' ? appointment.status !== 'concluido' : !activeAppointment(appointment.status))) return null
  const anchor = formatInTimeZone(kind === 'afterCompleted' ? appointment.endTime : appointment.startTime, zone, 'yyyy-MM-dd')
  const offset = kind === 'previousDay' ? -1 : kind === 'afterCompleted' ? 1 : 0
  const day = new Date(+new Date(anchor) + offset * 86400000).toISOString().slice(0, 10)
  const time = localTime(day, clock, zone)
  return Number.isFinite(time) ? new Date(time) : null
}

export async function scheduleAppointmentFollowUps(db: any, agent: any, destinationHash: string, now: Date) {
  const config = agent.configuracao
  if (!config.appointmentFollowUp) return
  const policy = pol(config)
  const companyId = agent.companyId
  const zone = (await loadBookingRules(db, companyId))?.timezone || config.timezone || 'America/Sao_Paulo'
  let cursor = 0
  for (let page = 0; page < 20; page++) {
    const appointments = await db.appointment.findMany({ where: { id: { gt: cursor }, companyId, botAgentId: agent.id, botConversationId: { not: null },
      status: { in: ['agendado', 'confirmado', 'concluido'] },
      startTime: { gte: new Date(+now - 3 * 86400000), lt: new Date(+now + 3 * 86400000) } },
      select: { id: true, status: true, startTime: true, endTime: true, serviceId: true }, orderBy: { id: 'asc' }, take: 100 })
    const events = appointments.filter((a: any) => a.serviceId && allowedBotService(config, a.serviceId)).flatMap((a: any) => reminderKind.options.flatMap(kind => {
      const due = followUpDue(kind, a, policy[kind], zone)
      if (!due || +due > +now || +now - +due > 3_600_000 || (kind !== 'afterCompleted' && +a.startTime <= +now)) return []
      const eventId = `appointment.reminder_due:${a.id}:${kind}:${+a.startTime}:${+a.endTime}`
      return [{ eventId, companyId, agentId: agent.id, destinationHash, payload: {
        schemaVersion: '2.0', type: 'appointment.reminder_due', appointmentId: a.id, start: a.startTime.toISOString(), end: a.endTime.toISOString(),
        kind, dueAt: due.toISOString(), timezone: zone,
      } }]
    }))
    if (events.length) await db.botIntegrationEvent.createMany({ data: events, skipDuplicates: true })
    if (appointments.length < 100) break
    cursor = appointments.at(-1).id
  }
}

async function eligible(db: any, event: any, snapshot: z.infer<typeof appointmentSnapshot>, config: any, now = new Date()) {
  const appointment = await db.appointment.findFirst({ where: { id: snapshot.appointmentId, companyId: event.companyId, botAgentId: event.agentId } })
  if (!appointment?.botConversationId || !appointment.serviceId || !allowedBotService(config, appointment.serviceId) ||
    appointment.startTime.toISOString() !== snapshot.start || appointment.endTime.toISOString() !== snapshot.end ||
    (snapshot.kind !== 'afterCompleted' && appointment.startTime <= now)) return null
  const zone = (await loadBookingRules(db, event.companyId))?.timezone || config.timezone || 'America/Sao_Paulo'
  const due = followUpDue(snapshot.kind, appointment, pol(config)[snapshot.kind], zone)
  if (!due || zone !== snapshot.timezone || due.toISOString() !== snapshot.dueAt || +due > +now || +now - +due > 3_600_000) return null
  const conversation = await db.conversa.findFirst({ where: { id: appointment.botConversationId, companyId: event.companyId },
    include: { botSession: { select: { paused: true } } } })
  const patientMatches = conversation && ((conversation.clientId && conversation.clientId === appointment.clientId) ||
    (conversation.leadId && conversation.leadId === appointment.leadId))
  if (!patientMatches || !conversation.appointmentFollowUpAllowed || !/^\+?\d{8,15}$/.test(conversation.phone || '') ||
    conversation.agentId !== event.agentId || conversation.botSession?.paused) return null
  return { appointment, conversation }
}

export async function deliverAppointmentFollowUp(event: any, config: any, db = prisma,
  render: (payload: object) => Promise<unknown>, stillConfigured: (config: any) => boolean) {
  // A committed marker is conservative: a crash after a provider submission must not send twice.
  if (event.sendingAt) return 'uncertain'
  const parsed = appointmentSnapshot.safeParse(event.payload)
  if (!parsed.success) return 'skipped'
  const snapshot = parsed.data
  if (db === prisma) {
    const checks = await Promise.all(['agendamentos', 'conversas'].map(code => canCompanyAccessModule(event.companyId, code)))
    if (checks.some(check => !check.hasAccess)) return 'skipped'
  }
  const initial = await eligible(db, event, snapshot, config)
  if (!initial) return 'skipped'
  const { appointment, conversation } = initial
  const policy = pol(config)
  const [unit, service, specialist, contact] = await Promise.all([
    db.empresa.findFirst({ where: { id: event.companyId, isActive: true, whatsappProvider: 'meta' }, select: { id: true, name: true } }),
    db.catalogItem.findFirst({ where: { id: appointment.serviceId, companyId: event.companyId }, select: { id: true, name: true } }),
    appointment.especialistaId ? db.usuario.findFirst({ where: { id: appointment.especialistaId, OR: [
      { companyId: event.companyId }, { companyAccess: { some: { companyId: event.companyId, isActive: true } } },
    ] }, select: { id: true, name: true } }) : null,
    appointment.clientId ? db.client.findFirst({ where: { id: appointment.clientId, companyId: event.companyId }, select: { name: true } }) :
      appointment.leadId ? db.lead.findFirst({ where: { id: appointment.leadId, companyId: event.companyId }, select: { name: true } }) : null,
  ])
  if (!unit || !service) return 'skipped'
  const name = contact?.name && !/^(contato whatsapp|cliente|sem nome)$/i.test(contact.name.trim()) ? contact.name.trim().slice(0, 120) : null
  const identity = botIdentity(event.companyId, event.agentId, 'live', conversation.phone, conversation.id)
  let reply: string | undefined
  try {
    const decision = followUpDecision.parse(await render({
      schemaVersion: '2.0', eventId: event.eventId, type: snapshot.type, appointmentId: appointment.id, followUp: snapshot.kind,
      status: appointment.status, start: snapshot.start, end: snapshot.end, timezone: snapshot.timezone, unit, service, specialist,
      patient: name ? { name } : {}, memoryKey: `agent:${event.agentId}:${identity.conversation.memoryKey}`,
    }))
    if (decision.action === 'skip') return 'skipped'
    reply = decision.reply
  } catch { reply = policy.fallbackReply }
  if (reply && (needsHuman(reply) || signalsEmergency(reply))) reply = undefined

  const mark = await db.botIntegrationEvent.updateMany({ where: {
    eventId: event.eventId, attempts: event.attempts + 1, sendingAt: null, failedAt: null, deliveredAt: null,
  }, data: { sendingAt: new Date() } })
  if (!mark.count) return 'uncertain'
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM conversas WHERE id = ${conversation.id} AND company_id = ${event.companyId} FOR UPDATE`
    await lockAppointmentResource(tx, event.companyId)
    await tx.$queryRaw`SELECT id FROM agentes_ia WHERE id = ${event.agentId} AND company_id = ${event.companyId} FOR SHARE`
    const agent = await tx.agenteIa.findFirst({ where: { id: event.agentId, companyId: event.companyId, isActive: true }, include: { configuracao: true } })
    const latest = agent && stillConfigured(agent.configuracao) ? await eligible(tx, event, snapshot, agent.configuracao) : null
    if (!latest || latest.conversation.phone !== conversation.phone) return 'skipped'
    const company = await tx.empresa.findFirst({ where: { id: event.companyId, isActive: true, whatsappProvider: 'meta' } })
    if (!company) return 'skipped'
    const inbound = latest.conversation.lastInboundAt
    const open = inbound && Date.now() - +new Date(inbound) < 24 * 3600000
    let providerMessageId: string | null
    let content: string
    if (open && reply) {
      content = reply
      providerMessageId = await sendBotWhatsApp(latest.conversation, company, content)
    } else if (!open && policy.reminderTemplateId && snapshot.kind !== 'afterCompleted') {
      const template = await getApprovedWhatsAppTemplate(event.companyId, policy.reminderTemplateId)
      if (template.category !== 'UTILITY' || template.name !== 'lembrete_de_agendamento' || template.language !== 'pt_BR') return 'skipped'
      const date = formatInTimeZone(new Date(snapshot.start), snapshot.timezone, "dd/MM/yyyy 'às' HH:mm")
      content = `Lembrete do agendamento na ${unit.name} em ${date}.`
      const sent = await sendMetaTemplateMessage({ companyId: event.companyId, phone: latest.conversation.phone, templateId: template.id,
        parameterValues: [name || 'paciente', unit.name, date] })
      providerMessageId = sent.providerMessageId
      if (!providerMessageId) return 'uncertain'
    } else return 'skipped'
    await tx.mensagem.upsert({
      where: { providerMessageId_conversationId: { providerMessageId, conversationId: conversation.id } }, update: {},
      create: { conversationId: conversation.id, sender: 'bot', content, providerMessageId, deliveryStatus: 'sent', sentAt: new Date(), origin: 'SellClin Follow-up' },
    })
    await tx.conversa.update({ where: { id: conversation.id }, data: { lastMessageAt: new Date() } })
    return 'sent'
  }, { timeout: 45_000 })
}
