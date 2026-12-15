import { prisma } from '../prisma.js'
import { bookingRuleConflicts, loadBookingRules, startOfClinicDay, withinWindow } from './clinic-booking-rules.js'
import { formatInTimeZone } from 'date-fns-tz'

export class AppointmentConflict extends Error {
  status = 409
  constructor() { super('Este horário já está ocupado. Escolha outro horário.') }
}
export class AppointmentScheduleConflict extends Error {
  constructor(readonly conflicts: string[], readonly canOverride: boolean) {
    const labels: Record<string, string> = { holiday: 'feriado', specialist_schedule: 'fora da escala do especialista', service_specialist: 'serviço sem vínculo com o especialista', service_schedule: 'fora do horário do serviço', blocked: 'bloqueio de agenda', clinic_hours: 'fora do horário da clínica' }
    super(`Conflito com as regras da agenda: ${conflicts.map(code => labels[code]).join(', ')}.`)
  }
}
export class InvalidAppointmentRange extends Error {}
type ManualBooking = { override: boolean; ownerId?: number; tags?: string[]; toOwnerFromCalendar?: boolean }
async function checkManualBooking(tx: any, item: any, options?: ManualBooking) {
  const rules = await loadBookingRules(tx, item.companyId)
  if (!rules || item.status === 'cancelado') return false
  const earliest = options?.toOwnerFromCalendar ? +startOfClinicDay(rules.timezone) : Date.now()
  if (+item.startTime < earliest) throw new InvalidAppointmentRange(
    options?.toOwnerFromCalendar ? 'Escolha um horário a partir de hoje.' : 'Escolha um horário futuro.',
  )
  const company = await tx.empresa.findUnique({ where: { id: item.companyId }, select: { ownerId: true, openHour: true, closeHour: true } })
  const ownerCalendar = !rules.ownerSchedule && options?.toOwnerFromCalendar && !item.especialistaId && company?.ownerId === item.professionalId
  const issues = bookingRuleConflicts(rules, { ...item, professionalId: company?.ownerId === item.professionalId ? item.professionalId : null }).filter(code => !ownerCalendar || code !== 'specialist_schedule')
  const day = formatInTimeZone(item.startTime, rules.timezone, 'yyyy-MM-dd')
  if (!company || !withinWindow(+item.startTime, +item.endTime, day, rules.timezone, { start: company.openHour, end: company.closeHour })) issues.push('clinic_hours')
  if (!issues.length) return false
  const canOverride = Boolean(options?.ownerId && company?.ownerId === options.ownerId)
  if (!canOverride || !options?.override) throw new AppointmentScheduleConflict(issues, canOverride)
  return true
}
export async function lockAppointmentResource(tx: any, companyId: number) {
  await tx.$queryRaw`SELECT id FROM empresas WHERE id = ${companyId} FOR UPDATE`
}
export async function assertAppointmentAvailable(tx: any, item: any, excludeId?: number, checkPatient = false) {
  if (!(+new Date(item.startTime) < +new Date(item.endTime))) throw new InvalidAppointmentRange('Informe um período válido para o agendamento.')
  if (item.status === 'cancelado') return
  const resource = item.especialistaId ? { especialistaId: item.especialistaId } : { professionalId: item.professionalId, especialistaId: null }
  const patient = [...(item.clientId ? [{ clientId: item.clientId }] : []), ...(item.leadId ? [{ leadId: item.leadId }] : [])]
  const occupied = await tx.appointment.findFirst({ where: {
    companyId: item.companyId, ...(excludeId ? { id: { not: excludeId } } : {}),
    ...(checkPatient && patient.length ? { OR: [resource, ...patient] } : resource),
    status: { not: 'cancelado' }, startTime: { lt: new Date(item.endTime) }, endTime: { gt: new Date(item.startTime) },
  }, select: { id: true } })
  if (occupied) throw new AppointmentConflict()
}
// All schedule writes use the same database lock; checking outside a transaction is not sufficient.
export async function createAppointmentSafely(args: any, db: any = prisma, options?: ManualBooking) {
  return db.$transaction(async (tx: any) => {
    await lockAppointmentResource(tx, args.data.companyId)
    await assertAppointmentAvailable(tx, args.data)
    const exception = await checkManualBooking(tx, args.data, options)
    const created = await tx.appointment.create(args)
    const { leadId, clientId, companyId } = args.data
    if (options?.tags && leadId) await tx.lead.updateMany({ where: { id: leadId, companyId }, data: { tags: options.tags } })
    else if (options?.tags && clientId) await tx.client.updateMany({ where: { id: clientId, companyId }, data: { tags: options.tags } })
    if (exception) await tx.auditLog.create({ data: { userId: options!.ownerId, action: 'EXCECAO_ESCALA_AGENDAMENTO', targetTable: 'Appointment', targetId: created.id, timestamp: new Date() } })
    return created
  })
}
export async function updateAppointmentSafely(args: any, companyId: number, db: any = prisma, options?: ManualBooking) {
  return db.$transaction(async (tx: any) => {
    await lockAppointmentResource(tx, companyId)
    const existing = await tx.appointment.findFirst({ where: { ...args.where, companyId } })
    if (!existing) throw new Error('Agendamento não encontrado')
    const changes = Object.fromEntries(Object.entries(args.data).filter(([, v]) => v !== undefined))
    const item = { ...existing, ...changes }
    await assertAppointmentAvailable(tx, item, existing.id)
    const changedSlot = ['professionalId', 'especialistaId', 'serviceId', 'startTime', 'endTime'].some(key =>
      (item[key] instanceof Date ? +item[key] : item[key]) !== (existing[key] instanceof Date ? +existing[key] : existing[key]))
    const restored = existing.status === 'cancelado' && item.status !== 'cancelado'
    const exception = (changedSlot || restored) && await checkManualBooking(tx, item, options)
    const updated = await tx.appointment.update(args)
    if (existing.botAgentId && (changedSlot || item.status === 'cancelado')) {
      await tx.task.updateMany({ where: { integrationKey: `bot-appointment:${existing.id}`, companyId, status: { not: 'completed' } },
        data: item.status === 'cancelado' ? { status: 'completed' } : { dueDate: item.startTime } })
    }
    if (exception) await tx.auditLog.create({ data: { userId: options!.ownerId, action: 'EXCECAO_ESCALA_AGENDAMENTO', targetTable: 'Appointment', targetId: updated.id, timestamp: new Date() } })
    return updated
  })
}
