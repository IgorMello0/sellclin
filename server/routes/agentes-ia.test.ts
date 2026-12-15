// @vitest-environment node
import express from 'express'
import type { Server } from 'node:http'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
const state = vi.hoisted(() => ({ db: {} as any, owner: true }))
vi.mock('../prisma.js', () => ({ prisma: state.db }))
vi.mock('../middleware/auth.js', () => ({
  auth: () => (req: any, _res: any, next: any) => { req.user = { id: 7, companyId: 2 }; next() },
  requireModule: () => (_req: any, _res: any, next: any) => next(),
  requireCompanyOwner: () => (_req: any, res: any, next: any) => state.owner ? next() : res.status(403).json({ success: false }),
}))
vi.mock('../services/bot-provider.js', () => ({ generateBotDecision: vi.fn().mockResolvedValue({ decision: {}, inputTokens: 1, outputTokens: 1 }), BotProviderError: class extends Error {}, providerErrorMessage: () => 'Falha da IA' }))
vi.mock('../services/bot-turn.js', () => ({ prepareBotTurn: vi.fn().mockResolvedValue({ reply: 'Teste', state: {}, inputTokens: 1, outputTokens: 1 }) }))
vi.mock('../services/bot-n8n.js', async importOriginal => ({
  ...await importOriginal<typeof import('../services/bot-n8n.js')>(),
  callBotWorkflow: vi.fn().mockResolvedValue({ decision: { action: 'answer', reply: 'Olá' }, inputTokens: 1, outputTokens: 1 }),
}))
import { router } from './agentes-ia.js'
import { issuePatientAgendaContext } from '../services/bot-agenda-access.js'
import { callBotWorkflow } from '../services/bot-n8n.js'
import { prepareBotTurn } from '../services/bot-turn.js'
let server: Server, base: string, agents: any[], configs: any[], counter: number
const matches = (o: any, where: any) => Object.entries(where).every(([k,v]) => v instanceof Date ? o[k]?.getTime() === v.getTime() : o[k] === v)
beforeAll(async () => {
  const app = express(); app.use(express.json()); app.use('/bots', router)
  server = await new Promise<Server>(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)) })
  base = `http://127.0.0.1:${(server.address() as any).port}/bots`
})
afterAll(async () => { await new Promise<void>(resolve => server.close(() => resolve())) })
beforeEach(() => {
  state.owner = true; counter = 10
  agents = [1,2,3].map(id => ({ id, companyId: id === 3 ? 9 : 2, name: `Bot ${id}`, basePrompt: 'Ajude', temperature: 0.7, isActive: false, updatedAt: new Date() }))
  configs = agents.map(a => ({ agentId: a.id, provider: 'openai', model: 'test', apiKey: 'private-test-key', knowledge: 'Rua A', maxResponses: 5, dailyLimit: 50, verifiedAt: new Date(), playgroundAt: new Date(), updatedAt: new Date() }))
  let tail = Promise.resolve()
  Object.assign(state.db, {
    botClinicSettings: { findUnique: vi.fn().mockResolvedValue(null) },
    $queryRaw: vi.fn().mockResolvedValue([{ ready: true }]),
    $transaction: (fn: any) => { const result = tail.then(() => fn(state.db)); tail = result.catch(() => {}); return result },
    agenteIa: {
      findFirst: vi.fn(async ({ where, include }: any) => { const agent = agents.find(a => matches(a,where)); return agent ? { ...agent, ...(include ? { configuracao: configs.find(c => c.agentId === agent.id) } : {}) } : null }),
      findMany: vi.fn(async ({ where }: any) => agents.filter(a => matches(a,where))), count: vi.fn().mockResolvedValue(2),
      create: vi.fn(async ({ data }: any) => { const agent = { id: ++counter, ...data }; agents.push(agent); return agent }),
      update: vi.fn(async ({ where, data }: any) => Object.assign(agents.find(a => a.id === where.id),data)),
      updateMany: vi.fn(async ({ where, data }: any) => { const items = agents.filter(a => matches(a,where)); items.forEach(a => Object.assign(a,data)); return { count: items.length } }),
      delete: vi.fn(async ({ where }: any) => { agents = agents.filter(a => a.id !== where.id) }),
    },
    botConfiguracao: { findUnique: vi.fn(async ({ where }: any) => configs.find(c => c.agentId === where.agentId)),
      create: vi.fn(async ({ data }: any) => { configs.push(data); return data }),
      updateMany: vi.fn(async ({ where, data }: any) => { const items = configs.filter(c => matches(c,where)); items.forEach(c => Object.assign(c,data)); return { count: items.length } }),
      upsert: vi.fn(async ({ where, create, update }: any) => { const c = configs.find(c => c.agentId === where.agentId); if (c) Object.assign(c, update); else configs.push(create) }),
    },
    professional: { findMany: vi.fn().mockResolvedValue([]) },
    empresa: { findUnique: vi.fn().mockResolvedValue({ whatsappProvider: 'meta' }) },
    conversa: { updateMany: vi.fn() }, botRun: { updateMany: vi.fn(), create: vi.fn(), aggregate: vi.fn().mockResolvedValue({}), findMany: vi.fn().mockResolvedValue([]) },
  })
})
async function call(path = '', method = 'GET', data?: any) { const response = await fetch(base+path, { method, headers: { 'Content-Type': 'application/json' }, ...(data ? { body: JSON.stringify(data) } : {}) }); return { status: response.status, body: await response.json() } }
it('protects the setup catalog and isolates operational edits without pausing a working bot', async () => {
  const config = configs[0]
  Object.assign(config, { executionMode: 'n8n', bookingEnabled: true, n8nSecret: 'private-workflow-secret' })
  agents[0].isActive = true
  state.db.catalogItem = { count: vi.fn().mockResolvedValue(0), findMany: vi.fn().mockResolvedValue([]) }
  state.db.usuario = { findMany: vi.fn().mockResolvedValue([]) }
  state.db.clinicBookingRules = { findUnique: vi.fn().mockResolvedValue(null) }
  state.db.botConfiguracao.update = vi.fn(async ({ data }) => Object.assign(config, data))
  const operation = { name: 'Assistente', bookingEnabled: true, serviceIds: [], nativeSdrTask: false, patientRead: false,
    handoffTerms: [], previousDay: null, sameDay: null, afterCompleted: null }

  state.owner = false
  expect((await call('/agenda/configuracao')).status).toBe(403)
  expect((await call('/1/operacao', 'PATCH', operation)).status).toBe(403)
  expect((await call('/1/configuracao')).status).toBe(403)
  state.owner = true
  expect((await call('/agenda/configuracao')).body.data).toEqual({ services: [], specialists: [], rules: null, soleProvider: null })
  expect(state.db.catalogItem.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ companyId: 2 }) }))
  expect((await call('/3/operacao', 'PATCH', operation)).status).toBe(404)
  expect((await call('/1/operacao', 'PATCH', { ...operation, serviceIds: [99] })).status).toBe(400)
  expect((await call('/1/operacao', 'PATCH', { ...operation, n8nSecret: 'override' })).status).toBe(400)
  expect((await call('/1/operacao', 'PATCH', operation)).status).toBe(200)
  expect(config.agendaAccess.serviceIds).toEqual([])
  expect(config.n8nSecret).toBe('private-workflow-secret')
  expect(config.verifiedAt).toBeInstanceOf(Date)
  expect(agents[0]).toMatchObject({ name: 'Assistente', isActive: true })
})
it('issues, scopes, rotates and revokes an n8n agenda token without exposing its hash', async () => {
  const config = configs[0]
  Object.assign(config, { executionMode: 'n8n', bookingEnabled: true, timezone: 'America/Sao_Paulo', workingDays: [0, 1, 2, 3, 4, 5, 6] })
  state.db.botConfiguracao.findUnique.mockImplementation(async ({ where }: any) => {
    const selected = configs.find(row => matches(row, where))
    if (!selected || !where.agendaTokenHash) return selected
    return { ...selected, agent: { companyId: 2, isActive: true, company: { isActive: true } } }
  })
  state.db.companySubscription = { findUnique: vi.fn().mockResolvedValue({ status: 'trialing', planCode: 'pro', trialEndsAt: new Date(Date.now() + 86400000) }) }
  state.db.planModule = { findMany: vi.fn().mockResolvedValue(['agendamentos', 'conversas'].map(code => ({ module: { code } }))) }
  state.db.empresa.findUnique.mockResolvedValue({ openHour: '09:00', closeHour: '10:00' })
  state.db.catalogItem = { findMany: vi.fn().mockResolvedValue([{ id: 8, professionalId: 7, name: 'Avaliação', durationMinutes: 30, professional: { name: 'Equipe' } }]) }
  state.db.appointment = { findMany: vi.fn().mockResolvedValue([]), create: vi.fn() }
  const date = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10)
  const slots = (token?: string, query = `serviceId=8&date=${date}`) => fetch(`${base}/agenda/disponibilidade?${query}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })

  expect((await slots()).status).toBe(401)
  expect((await call('/3/agenda/token', 'POST')).status).toBe(404)
  state.owner = false
  expect((await call('/1/agenda/token', 'POST')).status).toBe(403)
  state.owner = true
  const issued = await call('/1/agenda/token', 'POST')
  expect(issued.status).toBe(201)
  const token = issued.body.data.token
  expect(config.agendaTokenHash).toMatch(/^[a-f0-9]{64}$/)
  expect(config.agendaTokenHash).not.toBe(token)
  const settings = (await call('/1/configuracao')).body.data
  expect(settings.hasAgendaToken).toBe(true)
  expect(settings).not.toHaveProperty('agendaTokenHash')
  expect((await slots(token, `serviceId=8&date=${date}&companyId=9`)).status).toBe(400)
  expect((await slots(token, 'serviceId=8&date=2026-11-31')).status).toBe(400)
  const result = await slots(token)
  expect(result.status).toBe(200)
  expect(result.headers.get('cache-control')).toBe('no-store')
  expect((await result.json()).data).toHaveLength(2)
  expect(state.db.appointment.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ companyId: 2 }) }))
  expect(state.db.appointment.create).not.toHaveBeenCalled()
  const v2 = (query: string, path = 'disponibilidade', context?: string) => fetch(`${base}/v2/agenda/${path}?${query}`, {
    headers: { Authorization: `Bearer ${token}`, ...(context ? { 'X-SellClin-Patient-Context': context } : {}) },
  })
  const through = new Date(Date.now() + 4 * 86400000).toISOString().slice(0, 10)
  const batch = await (await v2(`serviceId=8&date=${date}&through=${through}&fromTime=09:30`)).json()
  expect(batch.data.days).toHaveLength(3)
  expect(batch.data.days[0].slots).toMatchObject([{ serviceId: 8, startLocal: `${date}T09:30:00-03:00` }])
  expect((await v2(`serviceId=8&date=${date}&through=2099-01-01`)).status).toBe(400)
  config.agendaAccess = { serviceIds: [7] }
  expect((await v2(`serviceId=8&date=${date}`)).status).toBe(404)
  Object.assign(config, { contractVersion: '2.0', agendaAccess: { patientRead: true, serviceIds: [8] } })
  state.db.conversa.findFirst = vi.fn().mockResolvedValue({ clientId: 33, leadId: null, botSession: { paused: false } })
  state.db.appointment.findMany.mockResolvedValue([])
  const context = issuePatientAgendaContext(2, 1, 5)
  expect((await v2('appointmentId=18', 'agendamentos')).status).toBe(403)
  expect((await v2('appointmentId=18', 'agendamentos', issuePatientAgendaContext(9, 1, 5))).status).toBe(403)
  expect((await v2('appointmentId=18&phone=55', 'agendamentos', context)).status).toBe(400)
  expect((await v2('appointmentId=18', 'agendamentos', context)).status).toBe(404)
  expect(state.db.appointment.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: { companyId: 2, OR: [{ clientId: 33 }], serviceId: { in: [8] }, id: 18 } }))
  config.contractVersion = '1.0'
  config.agendaAccess = undefined
  config.bookingEnabled = false
  expect((await slots(token)).status).toBe(403)
  config.bookingEnabled = true

  const nextToken = (await call('/1/agenda/token', 'POST')).body.data.token
  expect((await slots(token)).status).toBe(401)
  expect((await slots(nextToken)).status).toBe(200)
  expect((await call('/1/agenda/token', 'DELETE')).status).toBe(200)
  expect((await slots(nextToken)).status).toBe(401)
})
it('saves a two-minute n8n wait and rejects values beyond the supported bound', async () => {
  const data = { executionMode: 'n8n', n8nWebhookUrl: 'https://workflow.example.com/webhook/a', n8nSecret: 'workflow-private-token', n8nTimeoutSeconds: 120 }
  expect((await call('/1/configuracao', 'PUT', data)).status).toBe(200)
  expect((await call('/1/configuracao')).body.data.n8nTimeoutSeconds).toBe(120)
  expect((await call('/1/configuracao', 'PUT', { ...data, n8nTimeoutSeconds: 121 })).status).toBe(400)
  expect(configs[0].n8nTimeoutSeconds).toBe(120)
})
it('saves n8n without an AI key, never exposes its token, and invalidates it when changing destinations', async () => {
  const data = { executionMode: 'n8n', n8nWebhookUrl: 'https://workflow.example.com/webhook/a', n8nSecret: 'workflow-private-token' }
  expect((await call('/1/configuracao', 'PUT', data)).status).toBe(200)
  const saved = (await call('/1/configuracao')).body.data
  expect(saved.hasN8nSecret).toBe(true)
  expect(JSON.stringify(saved)).not.toContain('workflow-private-token')
  expect(configs[0].verifiedAt).toBe(null)
  expect((await call('/1/configuracao', 'PUT', { ...data, n8nSecret: '' })).status).toBe(200)
  expect(configs[0].n8nSecret).toBe('workflow-private-token')
  await call('/1/configuracao', 'PUT', { ...data, n8nSecret: '', n8nWebhookUrl: 'https://other.example.com/webhook/b' })
  expect(configs[0].n8nSecret).toBe(null)
  expect((await call('/1/ativar', 'POST', { approveCosts: true })).status).toBe(409)
})
it('allows one verified n8n bot to replace a native bot without needing an AI key', async () => {
  agents[1].isActive = true
  Object.assign(configs[0], { executionMode: 'n8n', apiKey: null, n8nWebhookUrl: 'https://workflow.example.com/webhook/a', n8nSecret: 'test' })
  expect((await call('/1/ativar', 'POST', { approveCosts: true })).status).toBe(200)
  expect(agents.filter(a => a.isActive).map(a => a.id)).toEqual([1])
})
it('activates a configured n8n assistant with synthetic checks and keeps its contract', async () => {
  agents[1].isActive = true
  Object.assign(configs[0], { executionMode: 'n8n', contractVersion: '1.0', n8nWebhookUrl: 'https://workflow.example.com/webhook/a',
    n8nSecret: 'private-workflow-token', verifiedAt: null, playgroundAt: null })
  const body = { approveCosts: true, validateAutomatically: true }
  const response = await call('/1/ativar', 'POST', body)
  expect(response.status).toBe(200)
  expect(callBotWorkflow).toHaveBeenCalledWith(expect.objectContaining({ contractVersion: '1.0' }),
    expect.objectContaining({ mode: 'connection_test', services: [], specialists: [] }))
  expect(prepareBotTurn).toHaveBeenCalledWith(expect.objectContaining({ companyId: 2, mode: 'playground', history: [], message: 'Olá' }))
  expect(configs[0].playgroundAt).toBeInstanceOf(Date)
  expect(agents.filter(agent => agent.isActive).map(agent => agent.id)).toEqual([1])
  const alreadyActive = await call('/1/ativar', 'POST', body)
  expect(alreadyActive.status).toBe(200)
  expect(JSON.stringify(alreadyActive.body)).not.toContain('private-workflow-token')
})
it('keeps the current assistant active if a new connection fails or changes during validation', async () => {
  agents[1].isActive = true
  Object.assign(configs[0], { executionMode: 'n8n', n8nWebhookUrl: 'https://workflow.example.com/webhook/a',
    n8nSecret: 'private-workflow-token', verifiedAt: null, playgroundAt: null })
  const body = { approveCosts: true, validateAutomatically: true }
  vi.mocked(callBotWorkflow).mockRejectedValueOnce(new Error('Connection failed'))
  expect((await call('/1/ativar', 'POST', body)).status).toBe(502)
  vi.mocked(prepareBotTurn).mockImplementationOnce(async () => {
    configs[0].updatedAt = new Date(configs[0].updatedAt.getTime() + 1)
    return { reply: 'Teste' } as Awaited<ReturnType<typeof prepareBotTurn>>
  })
  expect((await call('/1/ativar', 'POST', body)).status).toBe(409)
  expect(agents.filter(agent => agent.isActive).map(agent => agent.id)).toEqual([2])
  expect(configs[0].verifiedAt).toBeNull()
})
it('lists only the authenticated clinic and ignores a client-supplied companyId on create', async () => {
  expect((await call()).body.data).toHaveLength(2)
  const created = await call('', 'POST', { name: 'Novo', basePrompt: 'Ajude', companyId: 9, isActive: true })
  expect(created.status).toBe(201)
  expect(created.body.data).toMatchObject({ companyId: 2, isActive: false })
})
it('denies foreign agents and non-owner writes or credentials', async () => {
  expect((await call('/3/configuracao')).status).toBe(404)
  expect((await call('/3', 'DELETE')).status).toBe(404)
  state.owner = false
  expect((await call('/1/configuracao')).status).toBe(403)
  expect((await call('/1', 'PUT', { name: 'bad' })).status).toBe(403)
})
it('never returns the saved key and preserves it on a blank update', async () => {
  const result = await call('/1/configuracao')
  expect(JSON.stringify(result.body)).not.toContain('private-test-key')
  expect(result.body.data.hasApiKey).toBe(true)
  expect((await call('/1/configuracao', 'PUT', { provider: 'openai', model: 'test', apiKey: '', knowledge: 'new' })).status).toBe(200)
  expect(configs[0].apiKey).toBe('private-test-key')
  expect(configs[0].playgroundAt).toBeNull()
})
it('clears obsolete keys on provider switch and invalidates activation after edits', async () => {
  agents[0].isActive = true
  await call('/1/configuracao', 'PUT', { provider: 'anthropic', model: 'new' })
  expect(configs[0].apiKey).toBeNull()
  expect(configs[0].verifiedAt).toBeNull()
  expect(agents[0].isActive).toBe(false)
  expect((await call('/1/ativar', 'POST', { approveCosts: true })).status).toBe(409)
})
it('serializes concurrent activations, leaving exactly one active agent in this clinic', async () => {
  const responses = await Promise.all([call('/1/ativar', 'POST', { approveCosts: true }), call('/2/ativar', 'POST', { approveCosts: true })])
  expect(responses.map(r => r.status)).toEqual([200,200])
  expect(agents.filter(a => a.companyId === 2 && a.isActive)).toHaveLength(1)
  expect(agents[2].isActive).toBe(false)
})
it('duplicates settings into an inactive bot without returning the key', async () => {
  agents[0].isActive = true
  const result = await call('/1/duplicate', 'POST')
  expect(result.status).toBe(201)
  expect(result.body.data.isActive).toBe(false)
  expect(JSON.stringify(result.body)).not.toContain('private-test-key')
  expect(configs.at(-1)).toMatchObject({ agentId: result.body.data.id, knowledge: 'Rua A' })
})
it('deletes an owned bot and clears its queued runs and conversation links', async () => {
  expect((await call('/1', 'DELETE')).status).toBe(200)
  expect(agents.find(a => a.id === 1)).toBeUndefined()
  expect(state.db.botRun.updateMany).toHaveBeenCalled()
  expect(state.db.conversa.updateMany).toHaveBeenCalledWith({ where: { agentId: 1 }, data: { agentId: null } })
})
