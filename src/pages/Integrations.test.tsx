import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import Integrations from './Integrations'

const api = vi.hoisted(() => ({
  meta: { status: vi.fn(), repairWebhook: vi.fn() },
  uazapi: { status: vi.fn() },
  google: { status: vi.fn(), previewImport: vi.fn(), importAppointments: vi.fn() },
}))
vi.mock('@/lib/api', () => ({ whatsappMetaApi: api.meta, whatsappUazapiApi: api.uazapi, googleCalendarApi: api.google }))
vi.mock('@/components/whatsapp/TemplateCatalog', () => ({ TemplateCatalog: () => null }))
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ professional: { role: 'profissional' }, permissionsLoaded: true, hasModuleAccess: () => true }),
}))
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }))

beforeEach(() => {
  vi.resetAllMocks()
  api.google.status.mockResolvedValue({ success: true, data: {} })
  api.uazapi.status.mockResolvedValue({ success: true, data: {} })
})
afterEach(cleanup)

it('presents the connection action and keeps setup fields under support', async () => {
  api.meta.status.mockResolvedValue({ success: true, data: { coexistenceEnabled: true, coexistenceConfigured: true } })
  render(<MemoryRouter><Integrations /></MemoryRouter>)
  fireEvent.click(screen.getByRole('button', { name: /WhatsApp Oficial/ }))
  expect(await screen.findByRole('button', { name: 'Conectar WhatsApp' })).toBeTruthy()
  expect(screen.queryByText('Phone Number ID')).toBeNull()
  expect(screen.getByText('Opções para o suporte').closest('details')?.open).toBe(false)
})

it('offers a plain-language repair and keeps provider diagnostics collapsed', async () => {
  api.meta.status.mockResolvedValue({ success: true, data: {
    connected: true, officialMode: 'coexistence', webhookConfigured: false, webhookDiagnostic: 'Detalhe técnico de teste',
  } })
  api.meta.repairWebhook.mockResolvedValue({ success: true, data: {} })
  render(<MemoryRouter><Integrations /></MemoryRouter>)
  fireEvent.click(screen.getByRole('button', { name: /WhatsApp Oficial/ }))
  const repair = await screen.findByRole('button', { name: 'Verificar recebimento' })
  expect(screen.getByText('Precisa de atenção')).toBeTruthy()
  expect(screen.getByText('Detalhe técnico de teste').closest('details')?.open).toBe(false)
  fireEvent.click(repair)
  await waitFor(() => expect(api.meta.repairWebhook).toHaveBeenCalledWith('coexistence'))
})

it('imports only checked Google events into the selected agenda', async () => {
  api.meta.status.mockResolvedValue({ success: true, data: {} })
  api.google.status.mockResolvedValue({ success: true, data: { connected: true, status: 'connected' } })
  api.google.previewImport.mockResolvedValue({ success: true, data: {
    source: 'google-source',
    specialists: [{ id: 14, name: 'Especialista' }],
    events: [
      { id: 'a', title: 'Consulta A', startTime: '2030-12-11T14:00:00Z', endTime: '2030-12-11T14:30:00Z' },
      { id: 'b', title: 'Consulta B', startTime: '2030-12-11T15:00:00Z', endTime: '2030-12-11T15:30:00Z' },
    ],
  } })
  api.google.importAppointments.mockResolvedValue({ success: true, data: { results: [{ id: 'a', status: 'imported' }] } })
  render(<MemoryRouter><Integrations /></MemoryRouter>)
  fireEvent.click(screen.getByRole('button', { name: /Google Calendar/ }))
  expect(await screen.findByRole('button', { name: 'Enviar ao Google' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Importar do Google' }))
  fireEvent.click(await screen.findByRole('checkbox', { name: /Consulta A/ }))
  expect(screen.getByRole('button', { name: 'Importar selecionados (1)' })).toHaveProperty('disabled', true)
  fireEvent.change(screen.getByLabelText('Agenda de destino'), { target: { value: '14' } })
  fireEvent.click(screen.getByRole('button', { name: 'Importar selecionados (1)' }))
  expect(await screen.findByText('1 consulta importada.')).toBeTruthy()
  expect(api.google.importAppointments).toHaveBeenCalledWith({ source: 'google-source', eventIds: ['a'], specialistId: 14 })
  expect(screen.getByRole('link', { name: 'Abrir Agenda' }).getAttribute('href')).toBe('/agenda?data=2030-12-11&especialista=14')
})
