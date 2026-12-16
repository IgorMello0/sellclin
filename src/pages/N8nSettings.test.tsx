// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const api = vi.hoisted(() => ({ list: vi.fn(), getConfig: vi.fn(), create: vi.fn(), saveConfig: vi.fn(), testKey: vi.fn(), playground: vi.fn(), activate: vi.fn(), update: vi.fn(), getBookingSetup: vi.fn(), saveOperation: vi.fn(), saveBookingRules: vi.fn() }))
vi.mock('@/lib/api', () => ({ aiAgentsApi: api, appointmentsApi: api }))
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }))
import { MemoryRouter } from 'react-router-dom'
import N8nSettings from './N8nSettings'
import AgendaRulesDialog from './AgendaRulesDialog'
const ok = (data: any) => ({ success: true, data })
beforeEach(() => { vi.clearAllMocks(); api.list.mockResolvedValue(ok([])); api.create.mockResolvedValue(ok({ id: 5, name: 'Atendimento n8n', isActive: false })); api.saveConfig.mockResolvedValue(ok({ saved: true })); api.getConfig.mockResolvedValue(ok({ executionMode: 'n8n', n8nWebhookUrl: 'https://example.com/webhook/clinic', hasN8nSecret: true })); api.testKey.mockResolvedValue(ok({ verified: true })) })
afterEach(cleanup)
async function openSection(name: RegExp) {
  fireEvent.click(await screen.findByRole('button', { name }))
}
it('renders each returned batch part as an assistant message', async () => {
  api.list.mockResolvedValue(ok([{ id: 5, name: 'Existing', isActive: false }]))
  api.playground.mockResolvedValue(ok({ reply: 'Texto completo', messages: ['Primeira parte', 'Segunda parte'], state: {} }))
  render(<MemoryRouter><N8nSettings /></MemoryRouter>)
  await openSection(/Configurar integração/)
  fireEvent.click(screen.getByText('Testes e diagnóstico'))
  fireEvent.change(await screen.findByLabelText('Mensagem de teste'), { target: { value: 'Olá' } })
  fireEvent.click(screen.getByRole('button', { name: 'Enviar teste' }))
  await screen.findByText('Primeira parte', { exact: false })
  expect(screen.getByText('Segunda parte', { exact: false })).toBeTruthy()
  expect(screen.queryByText('Texto completo', { exact: false })).toBeNull()
  expect((screen.getByLabelText('Limite de espera (s)') as HTMLInputElement).max).toBe('120')
})
it('lets a configured assistant activate directly and pause from the same screen', async () => {
  api.list.mockResolvedValue(ok([{ id: 5, name: 'Luiza', isActive: false }]))
  api.activate.mockResolvedValue(ok({ id: 5, name: 'Luiza', isActive: true }))
  api.update.mockResolvedValue(ok({ id: 5, name: 'Luiza', isActive: false }))
  render(<MemoryRouter><N8nSettings /></MemoryRouter>)
  const activate = await screen.findByRole('button', { name: 'Ativar assistente' })
  expect(activate).toHaveProperty('disabled', false)
  expect(screen.getByRole('link', { name: 'Abrir agenda' }).getAttribute('href')).toBe('/agenda')
  expect(screen.queryByLabelText('Versão do contrato')).toBeNull()
  expect(screen.queryByLabelText('Mensagem de teste')).toBeNull()
  expect(screen.queryByRole('checkbox')).toBeNull()
  fireEvent.click(activate)
  await openSection(/Pausar assistente/)
  await screen.findByRole('button', { name: 'Ativar assistente' })
  expect(api.activate).toHaveBeenCalledWith(5, true)
  expect(api.update).toHaveBeenCalledWith(5, { isActive: false })
  expect(api.testKey).not.toHaveBeenCalled()
  expect(api.playground).not.toHaveBeenCalled()
})
it('shows an activation failure and leaves the assistant paused', async () => {
  api.list.mockResolvedValue(ok([{ id: 5, name: 'Luiza', isActive: false }]))
  api.activate.mockResolvedValue({ success: false, error: { message: 'O workflow recusou o token.' } })
  render(<MemoryRouter><N8nSettings /></MemoryRouter>)
  await openSection(/Ativar assistente/)
  expect((await screen.findByRole('alert')).textContent).toContain('recusou o token')
  expect(screen.queryByRole('button', { name: 'Pausar assistente' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Ativar assistente' })).toHaveProperty('disabled', false)
})
it('shows only n8n configuration without AI keys or the flow editor', async () => {
  render(<MemoryRouter><N8nSettings /></MemoryRouter>)
  await screen.findByText('Aguardando configuração')
  expect(screen.queryByLabelText('Endereço do webhook')).toBeNull()
  await openSection(/Configurar integração/)
  expect(await screen.findByLabelText('Endereço do webhook')).toBeTruthy()
  expect(screen.queryByLabelText('Modelo')).toBeNull()
  expect(screen.queryByRole('group', { name: 'Mecanismo de execução' })).toBeNull()
  expect(screen.queryByLabelText('Editor visual do fluxo')).toBeNull()
})
it('creates and saves an n8n connection without an AI credential', async () => {
  render(<MemoryRouter><N8nSettings /></MemoryRouter>)
  await openSection(/Configurar integração/)
  fireEvent.change(await screen.findByLabelText('Endereço do webhook'), { target: { value: 'https://example.com/webhook/clinic' } })
  fireEvent.change(screen.getByLabelText('Token de acesso'), { target: { value: 'private-token' } })
  fireEvent.click(screen.getByRole('button', { name: 'Salvar e verificar' }))
  await openSection(/^Confirmar$/)
  await waitFor(() => expect(api.saveConfig).toHaveBeenCalledWith(5, expect.objectContaining({ executionMode: 'n8n', n8nSecret: 'private-token' })))
  await screen.findByRole('button', { name: 'Ativar assistente' })
  await openSection(/Configurar integração/)
  await openSection(/^Alterar$/)
  expect(await screen.findByLabelText('Token de acesso')).toHaveProperty('value', '')
  await openSection(/Voltar ao atendimento/)
  expect(screen.getByRole('button', { name: 'Ativar assistente' })).toHaveProperty('disabled', false)
})
it('reuses an existing connection and blocks tests after an unsaved edit', async () => {
  api.list.mockResolvedValue(ok([{ id: 5, name: 'Existing', isActive: false }]))
  render(<MemoryRouter><N8nSettings /></MemoryRouter>)
  await openSection(/Configurar integração/)
  const input = await screen.findByLabelText('Endereço do webhook')
  expect((input as HTMLInputElement).value).toBe('https://example.com/webhook/clinic')
  fireEvent.change(input, { target: { value: 'https://other.example/webhook/clinic' } })
  fireEvent.click(screen.getByText('Testes e diagnóstico'))
  expect((screen.getByRole('button', { name: 'Testar workflow' }) as HTMLButtonElement).disabled).toBe(true)
  expect(api.create).not.toHaveBeenCalled()
})

it('uses the automatic test identity without requesting a phone', async () => {
  api.list.mockResolvedValue(ok([{ id: 5, name: 'Existing', isActive: false }]))
  render(<MemoryRouter><N8nSettings /></MemoryRouter>)
  await openSection(/Configurar integração/)
  fireEvent.click(screen.getByText('Testes e diagnóstico'))
  await screen.findByLabelText('Mensagem de teste')
  expect(screen.queryByLabelText('Telefone de teste')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Testar workflow' }))
  await waitFor(() => expect(api.testKey).toHaveBeenCalledWith(5))
})

it('saves an empty selection without interrupting an active assistant', async () => {
  api.list.mockResolvedValue(ok([{ id: 5, name: 'Luiza', isActive: true }]))
  api.getConfig.mockResolvedValue(ok({ executionMode: 'n8n', n8nWebhookUrl: 'https://example.com/webhook/clinic', hasN8nSecret: true, bookingEnabled: true, agendaAccess: { serviceIds: [23] } }))
  api.getBookingSetup.mockResolvedValue(ok({ services: [{ id: 23, name: 'Avaliação', durationMinutes: 30 }], specialists: [], rules: null }))
  api.saveOperation.mockResolvedValue(ok({ name: 'Luiza' }))
  render(<MemoryRouter><N8nSettings /></MemoryRouter>)
  await openSection(/^Preferências$/)
  fireEvent.click(screen.getByText('Serviços que a assistente pode agendar'))
  await openSection(/Ver serviços/)
  fireEvent.click(await screen.findByRole('checkbox', { name: /Avaliação/ }))
  await openSection(/Salvar preferências/)
  await waitFor(() => expect(api.saveOperation).toHaveBeenCalledWith(5, expect.objectContaining({ serviceIds: [] })))
  expect(api.saveConfig).not.toHaveBeenCalled()
  expect(api.update).not.toHaveBeenCalled()
})

it('links a named specialist and saves a weekly schedule and holiday from the agenda', async () => {
  api.list.mockResolvedValue(ok([{ id: 5, name: 'Luiza', isActive: false }]))
  api.getConfig.mockResolvedValue(ok({ executionMode: 'n8n', contractVersion: '2.0', n8nWebhookUrl: 'https://example.com/webhook/clinic', hasN8nSecret: true }))
  api.getBookingSetup.mockResolvedValue(ok({
    services: [{ id: 23, name: 'Avaliação', durationMinutes: 30 }],
    specialists: [{ id: 7, name: 'Dra. Ana' }],
    rules: null,
  }))
  api.saveBookingRules.mockImplementation(async rules => ok(rules))
  render(<AgendaRulesDialog businessHours={{ openHour: '08:00', closeHour: '18:30' }} />)
  await openSection(/Horários e disponibilidade/)
  fireEvent.click(await screen.findByText('Escolher profissionais'))
  fireEvent.click(screen.getByRole('checkbox', { name: 'Dra. Ana' }))
  expect(screen.getByText('Cadastre horários que comportem a duração do serviço')).toBeTruthy()
  await openSection(/Adicionar horário de Segunda/)
  fireEvent.change(screen.getByLabelText('Data sem atendimento'), { target: { value: '2026-12-25' } })
  await openSection(/Adicionar data/)
  await openSection(/Salvar disponibilidade/)
  await waitFor(() => expect(api.saveBookingRules).toHaveBeenCalledWith(expect.objectContaining({
    services: [{ serviceId: 23, specialistIds: [7] }],
    specialists: [{ specialistId: 7, hours: [{ weekday: 1, time: { start: '08:00', end: '18:30' } }] }],
    holidays: ['2026-12-25'],
  })))
})

it('preserva serviços e reverte a chave se a operação falhar',async()=>{
  api.list.mockResolvedValue(ok([{id:5,name:'Luiza',isActive:true}]))
  api.getConfig.mockResolvedValue(ok({executionMode:'n8n',n8nWebhookUrl:'https://example.org/webhook/a',hasN8nSecret:true,bookingEnabled:true,agendaAccess:{serviceIds:[3]}}))
  api.saveOperation.mockResolvedValueOnce({success:false,error:{message:'Agenda indisponível'}}).mockResolvedValueOnce(ok({name:'Luiza'}))
  render(<MemoryRouter><N8nSettings/></MemoryRouter>)
  const toggle=await screen.findByRole('switch',{name:'Agendamento automático'})
  fireEvent.click(toggle)
  await screen.findByText('Agenda indisponível')
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  fireEvent.click(toggle)
  await waitFor(()=>expect(toggle.getAttribute('aria-checked')).toBe('false'))
  expect(api.saveOperation).toHaveBeenCalledWith(5,expect.objectContaining({bookingEnabled:false,serviceIds:[3]}))
  expect(api.saveConfig).not.toHaveBeenCalled()
})

it('mantém a seleção restrita ao ligar o agendamento sem reconfigurar a conexão', async () => {
  api.list.mockResolvedValue(ok([{ id: 5, name: 'Luiza', isActive: true }]))
  api.getConfig.mockResolvedValue(ok({
    executionMode: 'n8n', n8nWebhookUrl: 'https://example.org/webhook/a', hasN8nSecret: true,
    bookingEnabled: false, agendaAccess: { serviceIds: [23] },
  }))
  api.saveOperation.mockResolvedValueOnce(ok({ name: 'Luiza' }))
  render(<MemoryRouter><N8nSettings /></MemoryRouter>)
  const toggle = await screen.findByRole('switch', { name: 'Agendamento automático' })
  fireEvent.click(toggle)
  await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'))
  expect(api.saveOperation).toHaveBeenCalledWith(5, expect.objectContaining({ bookingEnabled: true, serviceIds: [23] }))
  expect(api.saveConfig).not.toHaveBeenCalled()
})
