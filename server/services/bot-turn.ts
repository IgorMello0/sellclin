import { generateBotDecision, type BotHistory } from './bot-provider.js'
import { bookingInput, EMERGENCY_REPLY, externalAnswerClaimsOperation, groundedReply, HANDOFF_REPLY, needsHuman, normalizeBotText, recommendsEmergencyCare, signalsEmergency, verifiedFields, type BotState, type Slot } from './bot-policy.js'
import { botCatalog, botSpecialists, availableBotSlots } from './bot-agenda.js'
import { prisma } from '../prisma.js'
import { callBotWorkflow, type WorkflowHandoff } from './bot-n8n.js'
import { defaultPeriods, loadBookingRules, ownerProvides } from './clinic-booking-rules.js'
import { formatInTimeZone } from 'date-fns-tz'
import { advanceBotFlow } from './bot-flow-runtime.js'
import type { BotMedia } from './bot-media.js'
import { botIdentity } from './bot-identity.js'
import { agendaAccess, allowedBotService, issuePatientAgendaContext } from './bot-agenda-access.js'

export async function prepareBotTurn(input: { agent: any; config: any; companyId: number; message: string; history: BotHistory; state: BotState; responseCount: number; eventId?: string; mode?: string; conversationId?: number; providerMessageId?: string; timestamp?: string; media?: BotMedia; contact?: { name?: string; phone?: string } },
  deps = { db: prisma as any, generate: generateBotDecision }) {
  const { agent, config, companyId, message, history, responseCount } = input
  const state = { ...input.state }
  const result = { reply: '', messages: undefined as string[] | undefined, state, handoff: null as string | null, handoffContext: undefined as WorkflowHandoff | undefined, fields: {} as Record<string, string>, confirmSlot: null as Slot | null, inputTokens: 0, outputTokens: 0, httpStatus: undefined as number | undefined, decisionAction: undefined as string | undefined }
  const handoff = (reason: string, emergency = false, context?: WorkflowHandoff) => ({ ...result, state: { collected: state.collected || {}, appointmentId: state.appointmentId }, handoff: reason, handoffContext: context, reply: emergency ? `${EMERGENCY_REPLY}\n\n${HANDOFF_REPLY}` : HANDOFF_REPLY })
  const recentInbound = history.slice(history.map(m => m.role).lastIndexOf('assistant') + 1).filter(m => m.role === 'user').map(m => m.content).join('\n')
  const inbound = `${recentInbound}\n${message}`
  if (signalsEmergency(inbound)) return handoff('clinical_topic', true)
  if (needsHuman(inbound, Array.isArray(config.handoffTerms) ? config.handoffTerms : [])) return handoff('requested_human')
  const normalized = normalizeBotText(message).replace(/[.!?]$/, '')
  const managesAppointment = /^(?:remarcar|reagendar|solicitar alteracao)$/.test(normalized)
    || (!state.pending && !state.offers?.length && normalized === 'cancelar')
    || /\b(cancelar|remarcar|reagendar|alterar)\b.{0,45}\b(consulta|agendamento|reserva|avaliacao|horario marcado)\b/.test(normalized)
  if (config.executionMode === 'n8n' && config.contractVersion === '2.0' && managesAppointment) return handoff('scheduling', false, {
    reasonCode: 'scheduling', summary: 'Paciente pediu alteração ou cancelamento de um agendamento.', nextStep: 'Confirmar a consulta e tratar o pedido com o paciente.',
  })
  if (responseCount >= config.maxResponses) return handoff('response_limit')
  if (config.executionMode !== 'n8n' && config.flowDefinition) {
    const step = advanceBotFlow(config, message, state)
    if (step.kind === 'reply') return { ...result, ...step, decisionAction: 'flow' }
    const answer = await prepareBotTurn({ ...input, state: step.state, config: { ...config, flowDefinition: null } }, deps)
    return { ...answer, reply: [step.reply, answer.reply].filter(Boolean).join('\n\n'), state: { ...answer.state, flow: step.state.flow }, fields: { ...step.fields, ...answer.fields } }
  }
  const booking = input.media ? { kind: 'message' as const } : bookingInput(message, state)
  if (booking.kind === 'cancel' || booking.kind === 'expired') return { ...result, state: { collected: state.collected || {}, appointmentId: state.appointmentId }, reply: booking.kind === 'cancel' ? 'Seleção cancelada. Qual serviço e data você prefere?' : 'Vou consultar a disponibilidade novamente. Qual serviço e data você prefere?' }
  const rules = config.bookingEnabled ? await loadBookingRules(deps.db, companyId) : null
  const confirmation = (label: string) => `Você escolheu: ${label}. Para reservar, responda CONFIRMAR. Para mudar, responda CANCELAR.`
  if (config.bookingEnabled && booking.kind === 'select') {
    const serviceRule = rules?.services.find(service => service.serviceId === booking.slot.serviceId)
    if (serviceRule?.depositRequired) return handoff('booking_requires_deposit')
    const policy = serviceRule?.eligibility
    const next = { ...state, pending: booking.slot, offers: undefined, eligibility: undefined }
    return { ...result, state: next, reply: policy ? 'Qual a idade da pessoa que será atendida? Responda em anos completos.' : confirmation(booking.slot.label) }
  }
  if (config.bookingEnabled && state.pending && !input.media) {
    const policy = rules?.services.find(service => service.serviceId === state.pending!.serviceId)?.eligibility
    if (policy && state.eligibility?.age === undefined) {
      const age = /^(\d{1,3})(?: anos)?[.!]?$/i.exec(message.trim())?.[1]
      if (age === undefined || Number(age) > 120) return { ...result, reply: 'Informe a idade em anos completos ou responda CANCELAR.' }
      if (Number(age) < policy.minimumAge) return { ...result, state: { collected: state.collected, appointmentId: state.appointmentId },
        reply: `Este serviço atende a partir de ${policy.minimumAge} anos completos. Se precisar de orientação sobre o atendimento, peça para falar com a equipe.` }
      return { ...result, state: { ...state, eligibility: { age: Number(age) } },
        reply: policy.guardianForMinors && Number(age) < 18 ? 'Um responsável acompanhará a pessoa na avaliação? Responda SIM ou NÃO.' : confirmation(state.pending.label) }
    }
    if (policy?.guardianForMinors && state.eligibility!.age! < 18 && !state.eligibility?.guardian) {
      if (/^n(?:ã|a)o[.!]?$/i.test(message.trim())) return handoff('guardian_required')
      if (!/^sim[.!]?$/i.test(message.trim())) return { ...result, reply: 'Confirme com SIM se um responsável acompanhará a avaliação, ou responda CANCELAR.' }
      return { ...result, state: { ...state, eligibility: { ...state.eligibility, guardian: true } }, reply: confirmation(state.pending.label) }
    }
  }
  if (config.bookingEnabled && booking.kind === 'confirm') return { ...result, confirmSlot: booking.slot }
  const catalog = config.bookingEnabled ? (await botCatalog(companyId, deps.db)).filter((item: { id: number }) => allowedBotService(config, item.id)) : []
  const specialists = config.bookingEnabled ? await botSpecialists(companyId, deps.db) : []
  const v2 = config.executionMode === 'n8n' && config.contractVersion === '2.0'
  const timezone = rules?.timezone || config.timezone || 'America/Sao_Paulo'
  const fields = Array.isArray(config.qualificationFields) ? config.qualificationFields : ['nome', 'email', 'interesse']
  const knowledge = `${config.knowledge}\nCatálogo de serviços: ${JSON.stringify(catalog)}`
  const answer = config.executionMode === 'n8n' ? await callBotWorkflow(config, {
    eventId: input.eventId, mode: input.mode || 'playground',
    bot: { name: agent.name, instructions: `${config.instructions || ''}\n${agent.basePrompt}`, knowledge: config.knowledge },
    clinic: { timezone, currentDate: formatInTimeZone(new Date(), timezone, 'yyyy-MM-dd'), ...(v2 ? { periods: rules?.periods || defaultPeriods } : {}) },
    ...botIdentity(companyId, agent.id, input.mode || 'playground', input.contact?.phone, input.conversationId),
    message: { text: message.slice(0, 4000), message_id: input.providerMessageId, timestamp: input.timestamp, ...(input.media || {}) },
    history: history.slice(-14).map(m => ({ role: m.role === 'user' ? 'customer' : 'assistant', content: m.content.slice(0, 4000) })),
    state: { collected: state.collected || {}, pendingAppointment: state.pending || null },
    capabilities: { qualification: Boolean(config.qualifyEnabled), booking: Boolean(config.bookingEnabled), handoff: true },
    ...(v2 && config.bookingEnabled && config.agendaTokenHash && agendaAccess(config).patientRead && input.mode === 'live' && input.conversationId
      ? { patientAgendaContext: issuePatientAgendaContext(companyId, agent.id, input.conversationId) } : {}),
    qualificationFields: config.qualifyEnabled ? fields : [], services: v2 ? catalog.map((item: { id: number; professionalId: number }) => {
      const service = rules?.services.find(rule => rule.serviceId === item.id)
      return { ...item, ...(rules && ownerProvides(rules, item.professionalId, item.id) ? { ownerAvailable: true } : {}), bookingRules: service ? { eligibility: service.eligibility, modalities: service.modalities, depositRequired: service.depositRequired } : null }
    }) : catalog,
    specialists: v2 ? specialists.map((s: { id: number; name: string }) => ({
      ...s, serviceIds: rules?.services.filter(r => r.specialistIds.includes(s.id) && catalog.some((item: { id: number }) => item.id === r.serviceId)).map(r => r.serviceId) || [],
    })) : specialists,
  }) : await deps.generate({ provider: config.provider, model: config.model, apiKey: config.apiKey, prompt: `${config.instructions || ''}\n${agent.basePrompt}`, knowledge },
    [...history.slice(-14), { role: 'user', content: message }], JSON.stringify({ today: new Date().toISOString(), timezone: config.timezone, specialists, fields: config.qualifyEnabled ? fields : [], collected: state.collected || {}, bookingEnabled: config.bookingEnabled }))
  Object.assign(result, { inputTokens: answer.inputTokens, outputTokens: answer.outputTokens, httpStatus: 'httpStatus' in answer ? answer.httpStatus : undefined, decisionAction: answer.decision.action })
  const decision = answer.decision
  const emergency = recommendsEmergencyCare(decision.reply) || ('safety' in decision && decision.safety === 'seek_emergency_care')
  if (decision.clinical || decision.action === 'handoff' || emergency) {
    const context = v2 && 'handoffContext' in decision ? decision.handoffContext as WorkflowHandoff | undefined : undefined
    return handoff(decision.clinical || emergency ? 'clinical_topic' : context?.reasonCode || 'knowledge_missing', emergency, context)
  }
  if (config.qualifyEnabled) {
    result.fields = verifiedFields(decision.fields, fields, message)
    result.state = { ...state, collected: { ...state.collected, ...result.fields } }
  }
  if (decision.action === 'slots') {
    if (!config.bookingEnabled) return handoff('booking_disabled')
    if (!decision.serviceId || !decision.date) return { ...result, reply: 'Qual serviço e data você deseja agendar?' }
    const period = v2 && 'period' in decision ? decision.period as import('./clinic-booking-rules.js').BookingPeriod | undefined : undefined
    const slots = await availableBotSlots(companyId, decision.serviceId, decision.date, config, deps.db, new Date(), decision.specialistId, period)
    return { ...result, state: { ...result.state, offers: slots, pending: undefined, offeredAt: new Date().toISOString() }, reply: slots.length
      ? `Horários disponíveis:\n${slots.map((s, i) => `${i + 1}. ${s.label}`).join('\n')}\nResponda com o número do horário desejado.`
      : period ? 'Não encontrei horários nesse período. Você prefere outro período ou outra data?' : 'Não encontrei horários disponíveis para esse serviço nessa data. Informe outra data ou peça atendimento humano.' }
  }
  const externallySourced = v2 && config.externalKnowledge === true && 'knowledge' in decision && decision.knowledge
  if (decision.action === 'answer' && externallySourced && (needsHuman(decision.reply) || signalsEmergency(decision.reply))) return handoff('clinical_topic', signalsEmergency(decision.reply))
  if (decision.action === 'answer' && v2 && externalAnswerClaimsOperation(decision.reply)) return handoff('knowledge_missing')
  if (decision.action === 'answer' && !externallySourced && !groundedReply(decision, knowledge)) return handoff('knowledge_missing')
  // A qualification action can only ask for information. Factual answers require evidence.
  if (decision.action === 'qualify' && !decision.reply.includes('?')) return { ...result, reply: 'Como posso ajudar? Você pode perguntar sobre a clínica, informar seu serviço de interesse ou pedir um agendamento.' }
  return { ...result, reply: decision.reply, messages: 'messages' in decision ? decision.messages as string[] | undefined : undefined }
}
