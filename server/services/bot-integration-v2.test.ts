// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('../prisma.js', () => ({ prisma: {} }))
vi.mock('./bot-whatsapp.js', () => ({ sendBotWhatsApp: vi.fn().mockResolvedValue('wamid.reminder-test') }))
import { availableBotSlots, botCatalog, confirmBotAppointment } from './bot-agenda.js'
import { createAppointmentSafely } from './appointment-booking.js'
import { clinicBookingRulesSchema } from './clinic-booking-rules.js'
import { deliverBotIntegrationEvents, enqueueAppointmentConfirmed } from './bot-integration-events.js'
import { workflowDecisionSchema, workflowDecisionV2Schema } from './bot-n8n.js'
import { integrationHttpClient } from './integration-http.js'
import { prepareBotTurn } from './bot-turn.js'
import { deliverAppointmentFollowUp, followUpDecision, followUpDue, scheduleAppointmentFollowUps } from './bot-follow-up.js'
import { issuePatientAgendaContext, verifyPatientAgendaContext } from './bot-agenda-access.js'
import { sendBotWhatsApp } from './bot-whatsapp.js'

const day = '2026-11-30'
const hour = (value: string) => new Date(`${day}T${value}:00-03:00`)
const now = new Date('2026-11-26T12:00:00Z')
const rules = clinicBookingRulesSchema.parse({
  timezone: 'America/Sao_Paulo',
  periods: { morning: { start: '08:00', end: '12:00' }, afternoon: { start: '12:00', end: '18:30' }, evening: { start: '18:30', end: '20:00' } },
  holidays: [], blocks: [],
  specialists: [{ specialistId: 8, hours: [{ weekday: 1, time: { start: '08:00', end: '18:30' } }] }],
  services: [{ serviceId: 5, specialistIds: [8], hours: [{ weekday: 1, time: { start: '18:00', end: '18:30' } }] }],
})
const config = { agentId: 3, executionMode: 'n8n', contractVersion: '2.0', n8nWebhookUrl: 'https://n8n.example.com/webhook/chat', n8nSecret: 'chat-secret', eventWebhookUrl: 'https://n8n.example.com/webhook/event', eventWebhookSecret: 'event-secret', bookingEnabled: true, maxResponses: 10, knowledge: 'Rua A, 10.' }
function fixture() {
  const service = { id: 5, name: 'Avaliação', price: 0, professionalId: 7, durationMinutes: 30, professional: { name: 'Equipe' } }
  const db: any = {
    clinicBookingRules: { findUnique: vi.fn().mockResolvedValue({ rules }) },
    empresa: { findUnique: vi.fn().mockResolvedValue({ id: 2, name: 'Bucco', ownerId: 7, openHour: '08:00', closeHour: '20:00' }) },
    catalogItem: {
      findMany: vi.fn(async ({ where }: any) => where.companyId === 2 ? [service] : where.companyId === 4 ? [{ ...service, id: 19 }] : []),
      findFirst: vi.fn().mockResolvedValue({ id: 5, name: 'Avaliação' }),
    },
    usuario: { findMany: vi.fn().mockResolvedValue([{ id: 8, name: 'Especialista' }, { id: 9, name: 'Sem vínculo' }]), findFirst: vi.fn().mockResolvedValue({ id: 8, name: 'Especialista' }) },
    professional: { findFirst: vi.fn().mockResolvedValue({ id: 7, name: 'Equipe' }) },
    lead: { findFirst: vi.fn().mockResolvedValue({ id: 11, name: 'Maria' }), updateMany: vi.fn() },
    appointment: { findFirst: vi.fn().mockResolvedValue(null), findMany: vi.fn().mockResolvedValue([]), create: vi.fn(async ({ data }) => ({ ...data, id: 20 })) },
    auditLog: { create: vi.fn() }, conversationEvent: { create: vi.fn() },
    botIntegrationEvent: { upsert: vi.fn() },
    $queryRaw: vi.fn().mockResolvedValue([{ id: 2 }]),
  }
  db.$transaction = (fn: any) => fn(db)
  return db
}
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

it('binds patient agenda context to a single agent and clinic and expires it', () => {
  const token = issuePatientAgendaContext(2, 3, 8, +now)
  expect(verifyPatientAgendaContext(token, 2, 3, +now)).toMatchObject({ conversationId: 8 })
  expect(verifyPatientAgendaContext(token, 2, 4, +now)).toBeNull()
  expect(verifyPatientAgendaContext(token, 9, 3, +now)).toBeNull()
  expect(verifyPatientAgendaContext(token, 2, 3, +now + 300_000)).toBeNull()
  expect(verifyPatientAgendaContext('forged', 2, 3, +now)).toBeNull()
})

it('requires age and guardian before accepting explicit confirmation for an eligible minor', async () => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now)
  const db = fixture()
  db.clinicBookingRules.findUnique.mockResolvedValue({ rules: { ...rules, services: rules.services.map(service => ({
    ...service, eligibility: { minimumAge: 10, guardianForMinors: true },
  })) } })
  const [slot] = await availableBotSlots(2, 5, day, config, db, now)
  const step = (message: string, state: object) => prepareBotTurn({
    agent: { id: 3 }, config, companyId: 2, message, state, history: [], responseCount: 0,
  }, { db, generate: vi.fn() })
  const selection = await step('1', { offers: [slot], offeredAt: now.toISOString() })
  expect(selection.reply).toMatch(/idade/)
  expect((await step('CONFIRMAR', selection.state)).confirmSlot).toBeNull()
  expect((await step('9', selection.state)).state.pending).toBeUndefined()
  const age = await step('10', selection.state)
  expect(age.reply).toMatch(/responsável/)
  expect((await step('NÃO', age.state)).handoff).toBe('guardian_required')
  const guardian = await step('SIM', age.state)
  expect(guardian.reply).toMatch(/CONFIRMAR/)
  expect((await step('CONFIRMAR', guardian.state)).confirmSlot).toEqual(slot)
  expect(await confirmBotAppointment(db, { id: 1, companyId: 2 }, slot, config, { age: 10 })).toBeNull()
})

it('deduplicates follow-up scheduling and discards a canceled or changed reservation before contacting n8n', async () => {
  const db = fixture()
  const appointment = { id: 20, serviceId: 5, status: 'agendado', botConversationId: 11, startTime: hour('18:00'), endTime: hour('18:30') }
  const reminderTime = hour('08:30')
  const configured = { ...config, appointmentFollowUp: { sameDay: '08:30' } }
  expect(followUpDue('sameDay', appointment, '08:30', rules.timezone)).toEqual(reminderTime)
  expect(followUpDue('sameDay', { ...appointment, status: 'cancelado' }, '08:30', rules.timezone)).toBeNull()
  db.appointment.findMany.mockResolvedValue([appointment])
  const events = new Map()
  db.botIntegrationEvent.createMany = vi.fn(async ({ data, skipDuplicates }) => {
    expect(skipDuplicates).toBe(true)
    for (const row of data) if (!events.has(row.eventId)) events.set(row.eventId, row)
  })
  const agent = { id: 3, companyId: 2, configuracao: configured }
  await scheduleAppointmentFollowUps(db, agent, 'destination', reminderTime)
  await scheduleAppointmentFollowUps(db, agent, 'destination', reminderTime)
  expect(events.size).toBe(1)
  const event = [...events.values()][0]
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(reminderTime)
  const render = vi.fn()
  db.appointment.findFirst.mockResolvedValue({ ...appointment, status: 'cancelado' })
  expect(await deliverAppointmentFollowUp(event, configured, db, render, () => true)).toBe('skipped')
  db.appointment.findFirst.mockResolvedValue({ ...appointment, startTime: hour('17:00') })
  expect(await deliverAppointmentFollowUp(event, configured, db, render, () => true)).toBe('skipped')
  expect(await deliverAppointmentFollowUp({ ...event, sendingAt: reminderTime }, configured, db, render, () => true)).toBe('uncertain')
  expect(render).not.toHaveBeenCalled()
  expect(followUpDecision.safeParse({ action: 'send', reply: 'Lembrete', phone: '5521999999999' }).success).toBe(false)
})

it('rechecks consent immediately before sending and submits a live reminder at most once', async () => {
  const db = fixture()
  const localNow = hour('08:30')
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(localNow)
  const selected = { id: 20, serviceId: 5, status: 'agendado', leadId: 11, botConversationId: 9, startTime: hour('18:00'), endTime: hour('18:30') }
  const conversation = { id: 9, agentId: 3, leadId: 11, appointmentFollowUpAllowed: true, phone: '5500000000010', lastInboundAt: localNow }
  const configured = { ...config, appointmentFollowUp: { sameDay: '08:30' } }
  const event = { eventId: 'reminder-test', companyId: 2, agentId: 3, attempts: 0, payload: {
    schemaVersion: '2.0', type: 'appointment.reminder_due', appointmentId: 20, start: selected.startTime.toISOString(), end: selected.endTime.toISOString(),
    kind: 'sameDay', timezone: rules.timezone, dueAt: localNow.toISOString(),
  } }
  db.appointment.findFirst.mockResolvedValue(selected)
  db.empresa.findFirst = vi.fn().mockResolvedValue({ id: 2, name: 'Clínica', whatsappProvider: 'meta' })
  db.conversa = { findFirst: vi.fn(async () => ({ ...conversation })), update: vi.fn() }
  db.agenteIa = { findFirst: vi.fn().mockResolvedValue({ configuracao: configured }) }
  db.mensagem = { upsert: vi.fn() }
  db.botIntegrationEvent.updateMany = vi.fn().mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 1 }).mockResolvedValue({ count: 0 })
  vi.mocked(sendBotWhatsApp).mockClear()
  const answer = { action: 'send', reply: 'Olá! Sua consulta está marcada para hoje.' }
  const revoke = vi.fn(async () => {
    conversation.appointmentFollowUpAllowed = false
    return answer
  })
  expect(await deliverAppointmentFollowUp(event, configured, db, revoke, () => true)).toBe('skipped')
  expect(sendBotWhatsApp).not.toHaveBeenCalled()
  conversation.appointmentFollowUpAllowed = true
  const render = vi.fn().mockResolvedValue(answer)
  expect(await deliverAppointmentFollowUp({ ...event, eventId: 'second-reminder' }, configured, db, render, () => true)).toBe('sent')
  expect(await deliverAppointmentFollowUp({ ...event, eventId: 'second-reminder' }, configured, db, render, () => true)).toBe('uncertain')
  expect(sendBotWhatsApp).toHaveBeenCalledOnce()
  expect(render.mock.calls[0][0].memoryKey).toBe('agent:3:clinic:2:phone:5500000000010')
})

it('scopes the catalog even when two clinics use the same professional and checks selected service and specialist', async () => {
  const db = fixture()
  expect((await botCatalog(2, db)).map((s: any) => s.id)).toEqual([5])
  expect((await botCatalog(4, db)).map((s: any) => s.id)).toEqual([19])
  expect(await availableBotSlots(2, 19, day, config, db, now)).toEqual([])
  expect(await availableBotSlots(2, 5, day, config, db, now, 9)).toEqual([])
})

it('intersects local clinic, specialist, service and period windows before applying the limit', async () => {
  const db = fixture()
  expect(await availableBotSlots(2, 5, day, config, db, now, null, 'morning')).toEqual([])
  const slots = await availableBotSlots(2, 5, day, config, db, now, null, 'afternoon')
  expect(slots).toMatchObject([{ start: hour('18:00').toISOString(), end: hour('18:30').toISOString(), specialistId: 8, professionalId: 7 }])
  expect(await availableBotSlots(2, 5, day, config, db, now, null, 'evening')).toEqual([])
  db.clinicBookingRules.findUnique.mockResolvedValue(null)
  expect(await availableBotSlots(2, 5, day, config, db, now)).toEqual([])
  expect(await availableBotSlots(2, 5, day, { ...config, contractVersion: '1.0' }, db, now)).toHaveLength(8)
})

it('rejects invalid and past dates, unauthorized weekdays, holidays and newly blocked slots', async () => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now)
  const db = fixture()
  for (const date of ['2026-02-30', '2026-11-25', '2026-11-28', '2027-04-01']) {
    expect(await availableBotSlots(2, 5, date, config, db, now)).toEqual([])
  }
  const [slot] = await availableBotSlots(2, 5, day, config, db, now)
  db.clinicBookingRules.findUnique.mockResolvedValue({ rules: { ...rules, holidays: [day] } })
  expect(await availableBotSlots(2, 5, day, config, db, now)).toEqual([])
  db.clinicBookingRules.findUnique.mockResolvedValue({ rules: { ...rules, blocks: [{ start: hour('18:15').toISOString(), end: hour('19:00').toISOString(), specialistId: 8 }] } })
  expect(await confirmBotAppointment(db, { id: 10, companyId: 2 }, slot, config)).toBeNull()
  expect(db.appointment.create).not.toHaveBeenCalled()
  expect(db.botIntegrationEvent.upsert).not.toHaveBeenCalled()
})

it('allows only owner-approved manual scale exceptions and still rejects a real overlap', async () => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now)
  const db = fixture()
  const request = { data: { companyId: 2, professionalId: 7, especialistaId: 8, serviceId: 5, startTime: hour('17:00'), endTime: hour('17:30') } }
  await expect(createAppointmentSafely(request, db, { override: true, ownerId: 9 })).rejects.toMatchObject({ canOverride: false })
  await expect(createAppointmentSafely(request, db, { override: false, ownerId: 7 })).rejects.toMatchObject({ canOverride: true, conflicts: ['service_schedule'] })
  await expect(createAppointmentSafely(request, db, { override: true, ownerId: 7 })).resolves.toMatchObject({ id: 20 })
  expect(db.auditLog.create).toHaveBeenCalledOnce()
  db.appointment.findFirst.mockResolvedValue({ id: 24 })
  await expect(createAppointmentSafely(request, db, { override: true, ownerId: 7 })).rejects.toThrow('ocupado')
  expect(db.appointment.create).toHaveBeenCalledOnce()
})

it.each([8, null])('serializes a manual reservation against a bot confirmation for specialist %s or owner', async especialistaId => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now)
  const db = fixture()
  if (!especialistaId) db.clinicBookingRules.findUnique.mockResolvedValue({ rules: individualRules() })
  const [slot] = await availableBotSlots(2, 5, day, config, db, now)
  let held = Promise.resolve()
  db.$transaction = async (fn: any) => {
    let release: () => void
    const previous = held
    held = new Promise<void>(resolve => { release = resolve })
    await previous
    try { return await fn(db) } finally { release!() }
  }
  db.appointment.create.mockImplementation(async ({ data }: any) => {
    db.appointment.findFirst.mockResolvedValue({ id: 20 })
    db.appointment.findMany.mockResolvedValue([data])
    return { ...data, id: 20 }
  })
  const conversation = { id: 11, companyId: 2 }
  const request = { data: { companyId: 2, professionalId: 7, especialistaId, serviceId: 5, startTime: hour('18:00'), endTime: hour('18:30') } }
  const manual = createAppointmentSafely(request, db)
  const automatic = db.$transaction((tx: any) => confirmBotAppointment(tx, conversation, slot, config))
  await expect(manual).resolves.toMatchObject({ id: 20 })
  await expect(automatic).resolves.toBeNull()
  expect(db.appointment.create).toHaveBeenCalledOnce()
  expect(db.botIntegrationEvent.upsert).not.toHaveBeenCalled()
})

it('negotiates only configured fields per version and fails closed on cross-action fields', () => {
  const slots = { action: 'slots', reply: 'Consultando', period: 'afternoon', serviceId: 5, date: day }
  expect(workflowDecisionSchema.safeParse(slots).success).toBe(false)
  expect(workflowDecisionV2Schema.parse(slots).period).toBe('afternoon')
  expect(workflowDecisionV2Schema.safeParse({ ...slots, action: 'qualify' }).success).toBe(false)
  for (const schema of [workflowDecisionSchema, workflowDecisionV2Schema]) {
    expect(schema.parse({ action: 'answer', messages: ['Olá', 'Tudo bem?'], evidence: 'Olá' }).reply).toBe('Olá\n\nTudo bem?')
  }
})

it('accepts RAG references only on an enabled v2 connection and keeps emergency guidance', async () => {
  const db = fixture()
  const generate = vi.fn()
  let response: object = { action: 'answer', reply: 'Orientações gerais sobre a primeira visita.', knowledge: { category: 'educational', references: [{ sourceId: 'guia', excerpt: 'Primeira visita.' }] } }
  const fetch = vi.spyOn(integrationHttpClient, 'fetch').mockImplementation(async () => Response.json(response))
  const input = { agent: { id: 3, name: 'Luiza' }, config, companyId: 2, message: 'O que esperar da primeira visita?', history: [], state: {}, responseCount: 0 }
  expect((await prepareBotTurn(input, { db, generate })).handoff).toBe('knowledge_missing')
  const enabled = { ...input, config: { ...config, externalKnowledge: true } }
  expect((await prepareBotTurn(enabled, { db, generate })).reply).toMatch(/Orientações gerais/)
  const request = fetch.mock.calls.at(-1)![1]!
  expect(request.headers).toMatchObject({ 'X-SellClin-Schema-Version': '2.0' })
  expect(JSON.parse(String(request.body))).toMatchObject({ specialists: [{ id: 8, serviceIds: [5] }, { id: 9, serviceIds: [] }], capabilities: { externalKnowledge: true } })
  response = { ...response, reply: 'Agendamento confirmado para as 18h.' }
  expect((await prepareBotTurn(enabled, { db, generate })).handoff).toBe('knowledge_missing')
  response = { action: 'handoff', reply: 'Vou encaminhar', safety: 'seek_emergency_care', handoffContext: { reasonCode: 'clinical_topic', summary: 'Precisa de atendimento humano', nextStep: 'Avaliar urgência' } }
  const handoff = await prepareBotTurn(enabled, { db, generate })
  expect(handoff.reply).toMatch(/serviço de emergência.*equipe/s)
  expect(handoff.handoffContext?.reasonCode).toBe('clinical_topic')
  response = { action: 'handoff', reply: 'Procure o pronto atendimento agora.' }
  const legacy = await prepareBotTurn({ ...input, config: { ...config, contractVersion: '1.0' } }, { db, generate })
  expect(legacy.reply).toMatch(/serviço de emergência.*equipe/s)
})

it('queues a minimal stable event and claims a pending delivery at most once across workers', async () => {
  const db = fixture()
  const booking = { id: 20, serviceId: 5, professionalId: 7, especialistaId: 8, leadId: 11, startTime: hour('18:00'), endTime: hour('18:30'), status: 'agendado' }
  const conversation = { id: 10, companyId: 2, phone: '5531999999999' }
  await enqueueAppointmentConfirmed(db, conversation, booking, config, rules.timezone)
  const child = db.botIntegrationEvent.upsert.mock.calls[0][0].create
  expect(child.payload.patient).toEqual({ name: 'Maria' })
  expect(child.payload.appointment).toMatchObject({ service: { id: 5 }, specialist: { id: 8 }, unit: { id: 2 } })
  await enqueueAppointmentConfirmed(db, conversation, booking, config, rules.timezone)
  expect(db.botIntegrationEvent.upsert.mock.calls.map(([arg]: any) => arg.where.eventId)).toEqual(['appointment.confirmed:20', 'appointment.confirmed:20'])
  const row = { ...child, attempts: 0 }
  db.botIntegrationEvent.findMany = vi.fn(async () => [{ ...row, attempts: 0 }])
  db.botIntegrationEvent.updateMany = vi.fn(async ({ where, data }: any) => {
    if (!where.eventId || row.attempts !== where.attempts) return { count: 0 }
    Object.assign(row, data)
    return { count: 1 }
  })
  db.agenteIa = { findFirst: vi.fn().mockResolvedValue({ configuracao: config }) }
  const send = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
  await Promise.all([deliverBotIntegrationEvents(db, send, now), deliverBotIntegrationEvents(db, send, now)])
  expect(send).toHaveBeenCalledOnce()
  expect(send.mock.calls[0][1].headers).toMatchObject({ Authorization: 'Bearer event-secret', 'Idempotency-Key': 'appointment.confirmed:20' })
  expect(row.payload).toEqual({})
})

it('retries a transient error with the original event ID and stops after five attempts', async () => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now)
  const db = fixture()
  await enqueueAppointmentConfirmed(db, { companyId: 2 }, { id: 20, startTime: hour('18:00'), endTime: hour('18:30') }, config, rules.timezone)
  const row = { ...db.botIntegrationEvent.upsert.mock.calls[0][0].create, attempts: 0, nextAttemptAt: now, deliveredAt: null, failedAt: null }
  db.botIntegrationEvent.findMany = vi.fn(async ({ where }: any) => row.attempts < where.attempts.lt && !row.failedAt && row.nextAttemptAt <= where.nextAttemptAt.lte ? [{ ...row }] : [])
  db.botIntegrationEvent.updateMany = vi.fn(async ({ where, data }: any) => {
    if (!where.eventId || row.attempts !== where.attempts) return { count: 0 }
    Object.assign(row, data)
    return { count: 1 }
  })
  db.agenteIa = { findFirst: vi.fn().mockResolvedValue({ configuracao: config }) }
  const send = vi.fn().mockResolvedValue(new Response(null, { status: 503 }))
  for (let i = 0; i < 6; i++) {
    vi.setSystemTime(row.nextAttemptAt)
    await deliverBotIntegrationEvents(db, send, new Date())
  }
  expect(send).toHaveBeenCalledTimes(5)
  expect(new Set(send.mock.calls.map(([, request]) => request.headers['Idempotency-Key']))).toEqual(new Set(['appointment.confirmed:20']))
  expect(row.failedAt).toBeInstanceOf(Date)
  expect(row.payload).toEqual({})
})

function individualRules() {
  return clinicBookingRulesSchema.parse({ ...rules, specialists: [], services: [],
    ownerSchedule: { professionalId: 7, days: [1], includeUnlisted: true,
      hours: [{ weekday: 1, time: { start: '18:00', end: '18:30' } }] } })
}

it('books directly with the owner, without an employee or synthetic specialist', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  const db = fixture()
  db.usuario.findMany.mockResolvedValue([])
  db.clinicBookingRules.findUnique.mockResolvedValue({ rules: individualRules() })
  const slots = await availableBotSlots(2, 5, day, config, db, now)
  expect(slots).toHaveLength(1)
  expect(slots[0]).toMatchObject({ professionalId: 7, specialistId: null, start: hour('18:00').toISOString() })
  expect(await availableBotSlots(2, 5, day, config, db, now, 7)).toEqual([])
  const result = await confirmBotAppointment(db, { id: 15, companyId: 2 }, slots[0], config)
  expect(result).toMatchObject({ professionalId: 7, especialistaId: null, companyId: 2 })
})

it('keeps owner availability bounded by unit, procedure, opening hours and calendar', async () => {
  const db = fixture()
  const base = individualRules()
  for (const change of [
    { holidays: [day] }, { blocks: [{ start: hour('18:10').toISOString(), end: hour('18:20').toISOString() }] },
    { services: [{ serviceId: 5, specialistIds: [] }] },
    { ownerSchedule: { ...base.ownerSchedule, days: [2] } },
    { ownerSchedule: { ...base.ownerSchedule, professionalId: 77 } },
  ]) {
    db.clinicBookingRules.findUnique.mockResolvedValue({ rules: { ...base, ...change } })
    expect(await availableBotSlots(2, 5, day, config, db, now)).toEqual([])
  }
  db.clinicBookingRules.findUnique.mockResolvedValue({ rules: base })
  db.empresa.findUnique.mockResolvedValue({ ownerId: 7, openHour: '08:00', closeHour: '18:15' })
  expect(await availableBotSlots(2, 5, day, config, db, now)).toEqual([])
})
