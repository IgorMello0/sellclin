import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LeadRoutingSettingsView } from './LeadRoutingSettingsView'

const api = vi.hoisted(() => ({ getLeadRouting: vi.fn(), saveLeadRouting: vi.fn(), toast: vi.fn() }))
vi.mock('@/lib/api', () => ({ empresasApi: api }))
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ professional: { companyId: 3 } }) }))
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: api.toast }) }))

beforeEach(() => vi.resetAllMocks())
afterEach(cleanup)

it('reloads the saved semi-automatic mode and submits the complete configuration in one request', async () => {
  api.getLeadRouting.mockResolvedValue({ success: true, data: {
    mode: 'semi_automatic',
    sdrs: [{ id: 20, name: 'SDR 20', weight: 50 }, { id: 22, name: 'SDR 22', weight: 0 }],
  } })
  api.saveLeadRouting.mockResolvedValue({ success: true, data: { mode: 'semi_automatic' } })
  render(<LeadRoutingSettingsView />)
  const trigger = await screen.findByRole('combobox')
  expect(trigger.textContent).toContain('Semi-Automática')
  fireEvent.change(screen.getAllByRole('slider')[0], { target: { value: '100' } })
  fireEvent.click(screen.getByRole('button', { name: 'Salvar Alterações' }))
  await waitFor(() => expect(api.saveLeadRouting).toHaveBeenCalledExactlyOnceWith({
    mode: 'semi_automatic', weights: { 20: 100, 22: 0 },
  }))
})

it('shows a save error instead of claiming the configuration was saved', async () => {
  api.getLeadRouting.mockResolvedValue({ success: true, data: { mode: 'semi_automatic', sdrs: [] } })
  api.saveLeadRouting.mockResolvedValue({ success: false, error: { message: 'A equipe mudou.' } })
  render(<LeadRoutingSettingsView />)
  fireEvent.click(await screen.findByRole('button', { name: 'Salvar Alterações' }))
  await waitFor(() => expect(api.toast).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    title: 'Erro', description: 'A equipe mudou.',
  })))
})
