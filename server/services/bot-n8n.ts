import { randomUUID } from 'node:crypto'
import { integrationHttpClient } from './integration-http.js'
import { botDecisionSchema } from './bot-policy.js'
import { BotProviderError } from './bot-provider.js'
import { validateFlow } from './bot-flow-definition.js'
import { z } from 'zod'
import { periodSchema } from './clinic-booking-rules.js'

// A webhook has one HTTP response. Multiple WhatsApp messages travel as one bounded batch.
const baseWorkflowDecision = botDecisionSchema.extend({
  reply: botDecisionSchema.shape.reply.optional(),
  messages: z.array(z.string().trim().min(1).max(3000)).min(1).max(10).optional(),
})
const validateMessage = (value: z.infer<typeof baseWorkflowDecision>, ctx: z.RefinementCtx) => {
  if (!value.reply && !value.messages) ctx.addIssue({ code: 'custom', message: 'reply ou messages é obrigatório' })
  if (value.messages && !['answer', 'qualify'].includes(value.action)) ctx.addIssue({ code: 'custom', message: 'Lote permitido somente para answer ou qualify' })
}
const withReply = <T extends z.infer<typeof baseWorkflowDecision>>(value: T) => ({ ...value, reply: value.messages?.join('\n\n') || value.reply! })
export const workflowDecisionSchema = baseWorkflowDecision.superRefine(validateMessage).transform(withReply)
const shortText = (max: number) => z.string().trim().min(1).max(max)
export const handoffContextSchema = z.object({
  reasonCode: z.enum(['requested_human', 'clinical_topic', 'scheduling', 'commercial', 'knowledge_missing', 'other']),
  summary: shortText(500),
  nextStep: shortText(200),
}).strict()
export type WorkflowHandoff = z.infer<typeof handoffContextSchema>
export const workflowDecisionV2Schema = baseWorkflowDecision.extend({
  period: periodSchema.optional(),
  handoffContext: handoffContextSchema.optional(),
  safety: z.literal('seek_emergency_care').optional(),
  knowledge: z.object({
    category: z.enum(['institutional', 'educational']),
    references: z.array(z.object({ sourceId: shortText(160), excerpt: shortText(600) }).strict()).min(1).max(5),
  }).strict().optional(),
}).superRefine((value, ctx) => {
  validateMessage(value, ctx)
  if ((value.period && value.action !== 'slots') || (value.knowledge && value.action !== 'answer') ||
    ((value.handoffContext || value.safety) && value.action !== 'handoff')) {
    ctx.addIssue({ code: 'custom', message: 'Campo incompatível com a ação selecionada' })
  }
}).transform(withReply)

export function validWorkflowUrl(value: string) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.search && !url.port && !url.pathname.includes('/webhook-test/')
  } catch { return false }
}
export function botConnectionReady(config: any) {
  if (config?.executionMode !== 'n8n' && config?.flowDefinition) {
    return validateFlow(config.flowDefinition).length === 0 && (!config.flowDefinition.nodes.some((n: any) => n.type === 'ai') || Boolean(config.apiKey && config.model))
  }
  return Boolean(config && (config.executionMode === 'n8n' ? config.n8nSecret && config.n8nWebhookUrl : config.apiKey))
}
export function workflowPayload(payload: Record<string, any>, eventId: string, version = '1.0') {
  const sentAt = new Date().toISOString()
  const phone = payload.contact?.phone
  const chatId = phone ? `${phone}@s.whatsapp.net` : payload.conversation?.id || `test:${eventId}`
  return { ...payload, eventId, schemaVersion: version, sentAt,
    telefone: chatId, body: { event: 'messages.upsert' },
    message: { ...payload.message,
      message_id: payload.message?.message_id || eventId,
      chat_id: chatId, content_type: payload.message?.content_type || 'text',
      content: payload.message?.text || '',
      timestamp: payload.message?.timestamp || sentAt,
      content_url: payload.message?.content_url || '', event: 'incoming',
    },
  }
}
export async function callBotWorkflow(config: any, payload: Record<string, unknown>) {
  if (!validWorkflowUrl(config.n8nWebhookUrl || '') || !config.n8nSecret) throw new BotProviderError('workflow_configuration')
  const eventId = String(payload.eventId || `test-${randomUUID()}`)
  const version = config.contractVersion === '2.0' ? '2.0' : '1.0'
  const scopedPayload = version === '2.0' ? {
    ...payload,
    conversation: { ...(payload.conversation as object), memoryKey: `agent:${config.agentId}:${(payload.conversation as any)?.memoryKey || eventId}` },
    capabilities: { ...(payload.capabilities as object), externalKnowledge: config.externalKnowledge === true },
  } : payload
  const timeout = Math.min(120, Math.max(5, Number(config.n8nTimeoutSeconds) || 60))
  const signal = AbortSignal.timeout(timeout * 1000)
  try {
    const response = await integrationHttpClient.fetch(config.n8nWebhookUrl, {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.n8nSecret}`, 'X-SellClin-Event-Id': eventId, 'X-SellClin-Schema-Version': version },
      body: JSON.stringify(workflowPayload(scopedPayload, eventId, version)),
    }, undefined, { publicOnly: true, maxResponseBytes: 65536, timeoutMs: timeout * 1000 })
    if (!response.ok) throw new BotProviderError(response.status === 401 || response.status === 403 ? 'workflow_auth' : 'workflow_unavailable', response.status)
    const text = await response.text()
    if (Buffer.byteLength(text) > 65536) throw new BotProviderError('workflow_invalid_response')
    const decision = (version === '2.0' ? workflowDecisionV2Schema : workflowDecisionSchema).parse(JSON.parse(text))
    return { decision, inputTokens: 0, outputTokens: 0, httpStatus: response.status }
  } catch (error) {
    if (error instanceof BotProviderError) throw error
    if (signal.aborted) throw new BotProviderError('workflow_timeout')
    throw new BotProviderError('workflow_invalid_response')
  }
}
