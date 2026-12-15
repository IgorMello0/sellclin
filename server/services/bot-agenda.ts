import { formatInTimeZone } from 'date-fns-tz'
import { prisma } from '../prisma.js'
import { AppointmentConflict, assertAppointmentAvailable, lockAppointmentResource } from './appointment-booking.js'
import type { Slot } from './bot-policy.js'
import { activeServiceWhere, activeSpecialistWhere, ownerProvides, bookingRuleConflicts, defaultPeriods, loadBookingRules, localTime, validCalendarDate, withinWindow, type BookingPeriod } from './clinic-booking-rules.js'
import { enqueueAppointmentConfirmed } from './bot-integration-events.js'
import { agendaAccess, allowedBotService } from './bot-agenda-access.js'
import type { BookingEligibility } from './bot-policy.js'
import { activeSdrWhere } from './sdr-routing.js'

export async function botCatalog(companyId: number, db: any = prisma) {
  return db.catalogItem.findMany({ where: activeServiceWhere(companyId),
    select: { id: true, name: true, price: true, professionalId: true, durationMinutes: true, professional: { select: { name: true } } }, take: 100, orderBy: { name: 'asc' } })
}
export async function botSpecialists(companyId: number, db: any = prisma) {
  return db.usuario.findMany({ where: activeSpecialistWhere(companyId), select: { id: true, name: true }, take: 100, orderBy: { name: 'asc' } })
}
export async function availableBotSlots(companyId: number, serviceId: number, day: string, config: any, db: any = prisma, now = new Date(), specialistId: number | null = null, period?: BookingPeriod, exact?: Slot, fromTime?: string): Promise<Slot[]> {
  if (!validCalendarDate(day) || !allowedBotService(config, serviceId)) return []
  const rules = await loadBookingRules(db, companyId)
  if (config.contractVersion === '2.0' && config.executionMode === 'n8n' && !rules) return []
  const zone = rules?.timezone || config.timezone || 'America/Sao_Paulo'
  const today = formatInTimeZone(now, zone, 'yyyy-MM-dd')
  if (day < today || +new Date(day) - +new Date(today) > 90 * 86400000) return []
  const weekday = new Date(day).getUTCDay()
  const days = Array.isArray(config.workingDays) ? config.workingDays : [1, 2, 3, 4, 5]
  const teamDay = days.includes(weekday)
  const [company, catalog, specialists] = await Promise.all([
    db.empresa.findUnique({ where: { id: companyId }, select: { openHour: true, closeHour: true, ownerId: true } }),
    botCatalog(companyId, db),
    specialistId || rules ? botSpecialists(companyId, db) : [],
  ])
  const service = catalog.find((s: any) => s.id === serviceId)
  if (!company || !service || !service.durationMinutes || service.durationMinutes < 5 || service.durationMinutes > 480) return []
  const linked = rules?.services.find(s => s.serviceId === serviceId)?.specialistIds || []
  const candidates: ({ id: number; name: string } | null)[] = rules || specialistId
    ? specialists.filter((s: { id: number }) => (!specialistId || s.id === specialistId) && (!rules || linked.includes(s.id)))
    : [null]
  if (!teamDay) candidates.length = 0
  if (rules && !specialistId && company.ownerId === service.professionalId &&
      ownerProvides(rules, company.ownerId, serviceId) && rules.ownerSchedule?.days.includes(weekday)) {
    candidates.push(null)
  }
  if (!candidates.length) return []
  const start = localTime(day, company.openHour, zone)
  const close = localTime(day, company.closeHour, zone)
  if (!(start < close)) return []
  const resources = candidates.map(s => s ? { especialistaId: s.id } : { professionalId: service.professionalId, especialistaId: null })
  const resource = resources.length === 1 ? resources[0] : { OR: resources }
  const bookings = await db.appointment.findMany({ where: { companyId, ...resource,
    status: { not: 'cancelado' }, startTime: { lt: new Date(close) }, endTime: { gt: new Date(start) } }, select: { startTime: true, endTime: true, especialistaId: true } })
  const slots: Slot[] = []
  const periodWindow = period && (rules?.periods || defaultPeriods)[period]
  for (let t = start; t + service.durationMinutes * 60000 <= close && slots.length < 8; t += 30 * 60000) {
    const end = t + service.durationMinutes * 60000
    if (t <= +now + 15 * 60000 || (fromTime && t < localTime(day, fromTime, zone)) || (periodWindow && !withinWindow(t, end, day, zone, periodWindow))) continue
    const startTime = new Date(t)
    const endTime = new Date(end)
    const specialist = candidates.find(s => {
      if (exact && (exact.start !== startTime.toISOString() || exact.end !== endTime.toISOString() || exact.professionalId !== service.professionalId || (exact.specialistId ?? null) !== (s?.id ?? null))) return false
      if (rules && bookingRuleConflicts(rules, { startTime, endTime, serviceId, professionalId: service.professionalId, especialistaId: s?.id }).length) return false
      return !bookings.some((b: any) => (candidates.length === 1 || (b.especialistaId ?? null) === (s?.id ?? null)) && +new Date(b.startTime) < end && +new Date(b.endTime) > t)
    })
    if (specialist === undefined) continue
    slots.push({ serviceId, professionalId: service.professionalId, specialistId: specialist?.id ?? null, ...(specialist ? { specialistName: specialist.name } : {}), start: startTime.toISOString(), end: endTime.toISOString(),
      label: `${service.name} • ${specialist?.name || service.professional.name} • ${formatInTimeZone(startTime, zone, 'dd/MM/yyyy HH:mm')} (${zone})` })
  }
  return slots
}
export async function confirmBotAppointment(tx: any, conversation: any, slot: Slot, config: any, eligibility?: BookingEligibility) {
  await lockAppointmentResource(tx, conversation.companyId)
  if (conversation.leadId && !await tx.lead.findFirst({ where: { id: conversation.leadId, companyId: conversation.companyId }, select: { id: true } })) return null
  if (conversation.clientId && !await tx.client.findFirst({ where: { id: conversation.clientId, companyId: conversation.companyId }, select: { id: true } })) return null
  if (!Number.isFinite(+new Date(slot.start))) return null
  const rules = await loadBookingRules(tx, conversation.companyId)
  const serviceRule = rules?.services.find(service => service.serviceId === slot.serviceId)
  if (serviceRule?.depositRequired) return null
  const policy = serviceRule?.eligibility
  if (policy && (!Number.isInteger(eligibility?.age) || eligibility!.age! < policy.minimumAge ||
    (policy.guardianForMinors && eligibility!.age! < 18 && !eligibility?.guardian))) return null
  const day = formatInTimeZone(new Date(slot.start), rules?.timezone || config.timezone || 'America/Sao_Paulo', 'yyyy-MM-dd')
  // Revalidate ownership, service duration, clinic hours and conflicts at the time of confirmation.
  const slots = await availableBotSlots(conversation.companyId, slot.serviceId, day, config, tx, new Date(), slot.specialistId || null, undefined, slot)
  if (!slots.length) return null
  const data = { companyId: conversation.companyId, professionalId: slot.professionalId, serviceId: slot.serviceId,
    leadId: conversation.leadId, clientId: conversation.clientId, especialistaId: slot.specialistId || null, startTime: new Date(slot.start), endTime: new Date(slot.end), status: 'agendado', notes: 'Confirmado pelo contato no atendimento automático.',
    ...(config.executionMode === 'n8n' && config.agentId ? { botAgentId: config.agentId, botConversationId: conversation.id } : {}),
  }
  try { await assertAppointmentAvailable(tx, data, undefined, true) }
  catch (error) { if (error instanceof AppointmentConflict) return null; throw error }
  const created = await tx.appointment.create({ data })
  if (conversation.leadId) await tx.lead.updateMany({ where: { id: conversation.leadId, companyId: conversation.companyId }, data: { isScheduled: true } })
  await tx.conversationEvent.create({ data: { conversationId: conversation.id, type: 'bot_appointment_created', metadata: { appointmentId: created.id } } })
  if (config.executionMode === 'n8n' && agendaAccess(config).nativeSdrTask) {
    const lead = conversation.leadId ? await tx.lead.findFirst({ where: { id: conversation.leadId, companyId: conversation.companyId }, select: { sdrId: true } }) : null
    const owner = await tx.empresa.findUnique({ where: { id: conversation.companyId }, select: { ownerId: true } })
    const assignedToUserId = lead?.sdrId && await tx.usuario.findFirst({ where: {
      id: lead.sdrId, ...activeSdrWhere(conversation.companyId),
    }, select: { id: true } }) ? lead.sdrId : null
    const integrationKey = `bot-appointment:${created.id}`
    if (assignedToUserId || owner?.ownerId) await tx.task.upsert({ where: { integrationKey }, update: {}, create: {
      integrationKey, title: 'Acompanhar agendamento confirmado', description: `Agendamento #${created.id}. ${slot.label}`, dueDate: data.startTime,
      companyId: data.companyId, leadId: data.leadId, clientId: data.clientId, assignedToUserId, assignedToId: assignedToUserId ? null : owner.ownerId,
    } })
  }
  await enqueueAppointmentConfirmed(tx, conversation, created, config, rules?.timezone || config.timezone || 'America/Sao_Paulo')
  return created
}
