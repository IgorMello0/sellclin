import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import Integrations from './Integrations'

const api = vi.hoisted(() => ({
  meta: { status: vi.fn(), repairWebhook: vi.fn() },
  uazapi: { status: vi.fn() },
  google: { status: vi.fn(), importAppointments: vi.fn() },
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

it('starts importing directly with one click', async () => {
  api.meta.status.mockResolvedValue({ success: true, data: {} })
  api.google.status.mockResolvedValue({ success: true, data: { connected: true, status: 'connected' } })
  api.google.importAppointments.mockResolvedValue({ success: true, data: { results: [{ id: 'a', status: 'imported' }] } })
  render(<MemoryRouter><Integrations /></MemoryRouter>)
  fireEvent.click(screen.getByRole('button', { name: /Google Calendar/ }))
  expect(await screen.findByRole('button', { name: 'Enviar ao Google' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Importar do Google' }))
  await waitFor(() => expect(api.google.importAppointments).toHaveBeenCalledExactlyOnceWith())
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(await screen.findByRole('button', { name: 'Importar do Google' })).toBeTruthy()
})
