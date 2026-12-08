import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { BillingSettingsView } from './BillingSettingsView'

const api = vi.hoisted(() => ({ getStatus: vi.fn(), getUsage: vi.fn(), cancelSubscription: vi.fn(), cancelTrial: vi.fn() }))
vi.mock('@/lib/api', () => ({ billingApi: api }))
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }))

const enterprise = { planCode: 'enterprise', billingCycle: 'monthly', status: 'active', modules: [{ code: 'agenda', name: 'Agendamentos' }],
  canManageBilling: true, accessSource: 'abacatepay', abacateSubscriptionId: 'test-subscription' }

beforeEach(() => {
  vi.resetAllMocks()
  api.getStatus.mockResolvedValue({ success: true, data: enterprise })
})
afterEach(cleanup)

function renderBilling() {
  const refresh = vi.fn().mockResolvedValue(undefined)
  render(<MemoryRouter><BillingSettingsView clinicName="Clínica de teste" refreshPermissions={refresh} /></MemoryRouter>)
  return refresh
}

it('uses the actual plan and asks for confirmation before canceling', async () => {
  const refresh = renderBilling()
  await screen.findByRole('heading', { name: 'SellClin Enterprise' })
  expect(screen.queryByText('SellClin Pro')).toBeNull()
  expect(screen.queryByText('Ver limites e recursos')).toBeNull()
  expect(screen.queryByText('Agendamentos')).toBeNull()
  expect(api.getUsage).not.toHaveBeenCalled()
  api.cancelSubscription.mockResolvedValue({ success: true })
  api.getStatus.mockResolvedValue({ success: true, data: { ...enterprise, status: 'canceled' } })
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar assinatura' }))
  expect(api.cancelSubscription).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar cancelamento' }))
  await screen.findByText('Cancelado')
  expect(api.cancelSubscription).toHaveBeenCalledOnce()
  expect(refresh).toHaveBeenCalledOnce()
})

it('shows a shared plan without exposing billing actions to the selected branch', async () => {
  api.getStatus.mockResolvedValue({ success: true, data: { ...enterprise, coveredBySharedPlan: true, canManageBilling: false } })
  renderBilling()
  await screen.findByRole('heading', { name: 'SellClin Enterprise' })
  expect(screen.getByText(/coberta pela assinatura de outra clínica/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Cancelar assinatura' })).toBeNull()
  expect(api.getUsage).not.toHaveBeenCalled()
})

it('only invokes the trial cancellation endpoint for a trial', async () => {
  const trial = { ...enterprise, planCode: 'start', status: 'trialing', accessSource: 'trial', trialEndsAt: '2026-12-30T23:59:59Z', abacateSubscriptionId: null }
  api.getStatus.mockResolvedValue({ success: true, data: trial })
  api.cancelTrial.mockResolvedValue({ success: true })
  renderBilling()
  fireEvent.click(await screen.findByRole('button', { name: 'Cancelar teste' }))
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar cancelamento' }))
  await waitFor(() => expect(api.cancelTrial).toHaveBeenCalledOnce())
  expect(api.cancelSubscription).not.toHaveBeenCalled()
})
