import { formatInTimeZone, fromZonedTime } from 'date-fns-tz'
import { z } from 'zod'

const clock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
const id = z.number().int().positive().max(2147483647)
export const periodSchema = z.enum(['morning', 'afternoon', 'evening'])
export type BookingPeriod = z.infer<typeof periodSchema>
const interval = z.object({ start: clock, end: clock }).strict().refine(v => v.start < v.end)
const week = z.array(z.object({ weekday: z.number().int().min(0).max(6), time: interval }).strict()).max(56)
const zone = z.string().max(80).refine(value => { try { new Intl.DateTimeFormat('pt-BR', { timeZone: value }); return true } catch { return false } })
export function validCalendarDate(day: string) {
  const midnight = new Date(`${day}T00:00:00Z`)
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(+midnight) && midnight.toISOString().slice(0, 10) === day
}
const holiday = z.string().refine(validCalendarDate)
const instant = z.string().datetime({ offset: true })
export const clinicBookingRulesSchema = z.object({
  ownerSchedule: z.object({
    professionalId: id,
    days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
    hours: week.optional(),
    includeUnlisted: z.boolean(),
  }).strict().optional(),
  timezone: zone,
  periods: z.object({ morning: interval, afternoon: interval, evening: interval }).strict()
    .refine(p => p.morning.end <= p.afternoon.start && p.afternoon.end <= p.evening.start),
  specialists: z.array(z.object({ specialistId: id, hours: week }).strict()).max(100),
  services: z.array(z.object({ serviceId: id, ownerEnabled: z.boolean().optional(), specialistIds: z.array(id).max(100), hours: week.optional(),
    eligibility: z.object({ minimumAge: z.number().int().min(0).max(120), guardianForMinors: z.boolean() }).strict().optional(),
    modalities: z.array(z.enum(['in_person', 'online'])).min(1).max(2).optional(), depositRequired: z.boolean().optional(),
  }).strict()).max(100),
  holidays: z.array(holiday).max(400),
  blocks: z.array(z.object({ start: instant, end: instant, specialistId: id.optional(), serviceId: id.optional() }).strict()
    .refine(b => +new Date(b.start) < +new Date(b.end))).max(400),
}).strict().superRefine((rules, ctx) => {
  const unique = (ids: number[]) => new Set(ids).size === ids.length
  const specialistIds = rules.specialists.map(s => s.specialistId)
  if (!unique(specialistIds) || !unique(rules.services.map(s => s.serviceId)) ||
    rules.services.some(s => !unique(s.specialistIds) || s.specialistIds.some(id => !specialistIds.includes(id)))) {
    ctx.addIssue({ code: 'custom', message: 'Use vínculos únicos e cadastre a escala dos especialistas vinculados.' })
  }
})
export type ClinicBookingRules = z.infer<typeof clinicBookingRulesSchema>
export const defaultPeriods: ClinicBookingRules['periods'] = {
  morning: { start: '00:00', end: '12:00' },
  afternoon: { start: '12:00', end: '18:00' },
  evening: { start: '18:00', end: '23:59' },
}

export const activeServiceWhere = (companyId: number) => ({
  companyId, status: 'ativo' as const,
  professional: { OR: [{ companyId }, { ownedCompanies: { some: { id: companyId } } }] },
})
export const activeSpecialistWhere = (companyId: number) => ({
  isActive: true, emailVerified: true, OR: [
    { companyAccess: { some: { companyId, isActive: true, role: { isSpecialist: true } } } },
    { companyId, companyAccess: { some: { companyId, isActive: true, roleId: null } }, role: { isSpecialist: true } },
    { companyId, companyAccess: { none: {} }, role: { isSpecialist: true } },
  ],
})
export async function loadBookingRules(db: any, companyId: number): Promise<ClinicBookingRules | null> {
  const stored = await db.clinicBookingRules?.findUnique({ where: { companyId }, select: { rules: true } })
  return stored ? clinicBookingRulesSchema.parse(stored.rules) : null
}

export function startOfClinicDay(timezone = 'America/Sao_Paulo', now = new Date()) {
  return fromZonedTime(`${formatInTimeZone(now, timezone, 'yyyy-MM-dd')}T00:00:00`, timezone)
}

export async function bookingRuleReferencesValid(db: any, companyId: number, rules: ClinicBookingRules) {
  if (rules.ownerSchedule) {
    const clinic = await db.empresa.findUnique({ where: { id: companyId }, select: { ownerId: true } })
    if (clinic?.ownerId !== rules.ownerSchedule.professionalId) return false
  }
  const services = [...new Set([...rules.services.map(s => s.serviceId), ...rules.blocks.flatMap(b => b.serviceId ? [b.serviceId] : [])])]
  const specialists = [...new Set([...rules.specialists.map(s => s.specialistId), ...rules.blocks.flatMap(b => b.specialistId ? [b.specialistId] : [])])]
  const [serviceCount, specialistCount] = await Promise.all([
    db.catalogItem.count({ where: { ...activeServiceWhere(companyId), id: { in: services } } }),
    db.usuario.count({ where: { ...activeSpecialistWhere(companyId), id: { in: specialists } } }),
  ])
  return serviceCount === services.length && specialistCount === specialists.length
}

export function localTime(day: string, clock: string, zone: string) {
  const date = fromZonedTime(`${day}T${clock}:00`, zone)
  return Number.isFinite(+date) && formatInTimeZone(date, zone, 'yyyy-MM-dd HH:mm') === `${day} ${clock}` ? +date : NaN
}

export function withinWindow(start: number, end: number, day: string, zone: string, window: { start?: string; end?: string }) {
  if (!window.start || !window.end) return false
  return start >= localTime(day, window.start, zone) && end <= localTime(day, window.end, zone)
}

export function ownerProvides(rules: ClinicBookingRules, professionalId?: number | null, serviceId?: number | null) {
  const schedule = rules.ownerSchedule
  if (!schedule || schedule.professionalId !== professionalId) return false
  if (!serviceId) return true
  const rule = rules.services.find(s => s.serviceId === serviceId)
  return rule ? rule.ownerEnabled === true : schedule.includeUnlisted
}

export function bookingRuleConflicts(rules: ClinicBookingRules, range: {
  startTime: Date; endTime: Date; professionalId?: number | null; serviceId?: number | null; especialistaId?: number | null
}) {
  const start = +range.startTime
  const end = +range.endTime
  const day = formatInTimeZone(range.startTime, rules.timezone, 'yyyy-MM-dd')
  const weekday = Number(formatInTimeZone(range.startTime, rules.timezone, 'i')) % 7
  const service = rules.services.find(s => s.serviceId === range.serviceId)
  const specialist = rules.specialists.find(s => s.specialistId === range.especialistaId)
  const covers = (hours: z.infer<typeof week>) => hours.some(w => w.weekday === weekday && withinWindow(start, end, day, rules.timezone, w.time))
  const conflicts: string[] = []
  if (rules.holidays.includes(day)) conflicts.push('holiday')
  const owner = rules.ownerSchedule
  if (owner && !range.especialistaId && owner.professionalId === range.professionalId) {
    const custom = owner.hours?.filter(w => w.weekday === weekday)
    if (!owner.days.includes(weekday) || (custom?.length && !covers(custom))) conflicts.push('specialist_schedule')
    if (!ownerProvides(rules, range.professionalId, range.serviceId)) conflicts.push('service_specialist')
  } else {
    if (!specialist || !covers(specialist.hours)) conflicts.push('specialist_schedule')
    if (range.serviceId && (!service || !range.especialistaId || !service.specialistIds.includes(range.especialistaId))) conflicts.push('service_specialist')
  }
  if (service?.hours && !covers(service.hours)) conflicts.push('service_schedule')
  if (rules.blocks.some(b => (!b.serviceId || b.serviceId === range.serviceId) &&
    (!b.specialistId || b.specialistId === range.especialistaId) && +new Date(b.start) < end && +new Date(b.end) > start)) conflicts.push('blocked')
  return conflicts
}
