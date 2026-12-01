import { createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { getJwtSecret } from '../config/security.js'

export const agendaId = z.number().int().positive().max(2147483647)
export const agendaAccessSchema = z.object({
  serviceIds: z.array(agendaId).max(100).optional(),
  patientRead: z.boolean().default(false),
  nativeSdrTask: z.boolean().default(false),
  googleSync: z.boolean().default(false),
}).strict()
export const localClock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
export const followUpPolicySchema = z.object({
  previousDay: localClock.nullable().default(null),
  sameDay: localClock.nullable().default(null),
  afterCompleted: localClock.nullable().default(null),
  fallbackReply: z.string().trim().min(1).max(1000).optional(),
  reminderTemplateId: agendaId.optional(),
}).strict()
export const agendaAccess = (config: any) => agendaAccessSchema.parse(config?.agendaAccess || {})
export const allowedBotService = (config: any, id: number) => agendaAccess(config).serviceIds?.includes(id) ?? true

const contextSchema = z.object({ agentId: agendaId, companyId: agendaId, conversationId: agendaId, exp: z.number().int() }).strict()
const sign = (value: string) => createHmac('sha256', getJwtSecret()).update(`sellclin-patient-agenda:v1:${value}`).digest()
export function issuePatientAgendaContext(companyId: number, agentId: number, conversationId: number, now = Date.now()) {
  const body = Buffer.from(JSON.stringify({ agentId, companyId, conversationId, exp: now + 300_000 })).toString('base64url')
  return `${body}.${sign(body).toString('base64url')}`
}
export function verifyPatientAgendaContext(value: string, companyId: number, agentId: number, now = Date.now()) {
  const match = /^([A-Za-z0-9_-]{1,256})\.([A-Za-z0-9_-]{43})$/.exec(value)
  if (!match) return null
  const signature = Buffer.from(match[2], 'base64url')
  if (!timingSafeEqual(signature, sign(match[1]))) return null
  try {
    const parsed = contextSchema.parse(JSON.parse(Buffer.from(match[1], 'base64url').toString()))
    return parsed.companyId === companyId && parsed.agentId === agentId && parsed.exp > now ? parsed : null
  } catch { return null }
}
