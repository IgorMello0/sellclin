import { z } from 'zod'

export const botDecisionSchema = z.object({
  action: z.enum(['answer', 'handoff', 'qualify', 'slots']),
  reply: z.string().min(1).max(3000),
  evidence: z.string().max(2000).default(''),
  clinical: z.boolean().default(false),
  serviceId: z.number().int().positive().nullable().default(null),
  specialistId: z.number().int().positive().nullable().default(null),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
  fields: z.array(z.object({ key: z.string().max(60), value: z.string().max(500) })).max(12).default([]),
}).strict()
export type BotDecision = z.infer<typeof botDecisionSchema>
export type Slot = { serviceId: number; professionalId: number; specialistId?: number | null; specialistName?: string; label: string; start: string; end: string }
export type BookingEligibility = { age?: number; guardian?: boolean }
export type BotState = { offers?: Slot[]; pending?: Slot; offeredAt?: string; collected?: Record<string, string>; appointmentId?: number; eligibility?: BookingEligibility; flow?: { revision: string; nodeId: string; waiting: boolean } }
export const normalizeBotText = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
export function needsHuman(message: string, terms: string[] = []) {
  const text = normalizeBotText(message)
  return /\b(humano|atendente|recepcionista|diagnostico|medicamento|dosagem|sangramento|suicidio|falta de ar|dor no peito)\b/.test(text)
    || /falar (com|com a|com o) (pessoa|equipe|medic|doutor)/.test(text)
    || terms.some(term => term.trim() && text.includes(normalizeBotText(term)))
}
export function bookingInput(message: string, state: BotState, now = Date.now()) {
  const normalized = normalizeBotText(message).replace(/[.!]$/, '')
  if (normalized === 'cancelar') return { kind: 'cancel' as const }
  const fresh = state.offeredAt && now - new Date(state.offeredAt).getTime() < 15 * 60_000
  if (!fresh && (state.pending || state.offers?.length)) return { kind: 'expired' as const }
  if (normalized === 'confirmar' && state.pending) return { kind: 'confirm' as const, slot: state.pending }
  if (/^[1-9]\d?$/.test(normalized) && state.offers?.[Number(normalized) - 1]) return { kind: 'select' as const, slot: state.offers[Number(normalized) - 1] }
  return { kind: 'message' as const }
}
export function verifiedFields(fields: BotDecision['fields'], allowed: string[], message: string) {
  return Object.fromEntries(fields.filter(f => allowed.includes(f.key) && f.value.trim() && normalizeBotText(message).includes(normalizeBotText(f.value)))
    .filter(f => f.key !== 'email' || z.string().email().safeParse(f.value).success).map(f => [f.key, f.value.trim()]))
}
export function groundedReply(decision: BotDecision, knowledge: string) {
  return Boolean(decision.evidence.trim() && normalizeBotText(knowledge).includes(normalizeBotText(decision.evidence)))
}
export const EMERGENCY_REPLY = 'Se houver uma emergência ou risco imediato, procure um serviço de emergência agora.'
export function signalsEmergency(message: string) {
  return /\b(falta de ar|dificuldade para respirar|dor no peito|sangramento intenso|hemorragia|suicidio|me matar|desmaio)\b/.test(normalizeBotText(message))
}
export function recommendsEmergencyCare(reply: string) {
  return /\b(procure|busque|va|ligue)\b[^.!?\n]{0,100}\b(emergencia|urgencia|pronto[- ](?:socorro|atendimento)|samu)\b/.test(normalizeBotText(reply))
}
export function externalAnswerClaimsOperation(reply: string) {
  return /\b(agendament[oa]|reserva|consulta|pagamento)\s+(confirmad[oa]|cancelad[oa]|remarcad[oa]|efetuad[oa])\b|\b(confirmei|agendei|reservei|remarquei|cancelei)\b|\b(temos|ha|encontrei)\s+(um\s+)?horari[oa]s?\b|\bhorari[oa]s?\s+(disponivel|disponiveis|livre|livres)\b/i.test(normalizeBotText(reply))
}
export const HANDOFF_REPLY = 'Vou encaminhar sua conversa para a equipe da clínica continuar o atendimento.'
