import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import PlatformClientDetails from '@/components/platform/PlatformClientDetails'
import { parseMoney, whatsappSummary } from '@/lib/platform-format'
const clinic = { id: 8, name: 'Clínica Exemplo', isActive: true, owner: { name: 'Ana', email: 'ana@example.invalid' }, activation: 'active' as const, inviteExpiresAt: null,
  subscription: { planCode: 'pro', billingCycle: 'monthly', accessSource: 'manual', status: 'active', accessEndsAt: '2027-01-01T02:59:59.999Z' } }
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
function fixture() {
  const detail = { company: { id: 8, name: clinic.name, isActive: true, owner: clinic.owner, platformProfile: { priceCents: 29700, implementation: 'scheduled', notes: 'Nota interna reservada' }, subscription: { ...clinic.subscription, manualAccessEndsAt: clinic.subscription.accessEndsAt } }, payments: [], events: [], legacy: [], paymentsTotal: 0, eventsTotal: 0, page: 1 }
  const fetch = vi.fn().mockImplementation((_url, options) => Promise.resolve({ ok: true, status: 200, json: async () => ({ success: true, data: options.method === 'GET' ? detail : { updated: true } }) }))
  vi.stubGlobal('fetch', fetch)
  return { fetch, detail }
}
it('formats exact cents and never includes internal notes in the WhatsApp summary', () => {
  expect(parseMoney('297,01')).toBe(29701)
  expect(() => parseMoney('29.701')).toThrow()
  expect(() => parseMoney('-1')).toThrow()
  const summary = whatsappSummary({ ...clinic, platformProfile: { priceCents: 29700, notes: 'Nota interna reservada' } })
  expect(summary).toContain('297,00'); expect(summary).toContain(clinic.owner.email)
  expect(summary).not.toContain('Nota interna reservada')
})
it('saves separate contact and implementation fields without changing the login email', async () => {
  const { fetch } = fixture(); render(<PlatformClientDetails clinic={clinic} onClose={vi.fn()} onChanged={vi.fn()} />)
  fireEvent.change(await screen.findByLabelText('E-mail de contato'), { target: { value: 'financeiro@example.invalid' } })
  fireEvent.click(screen.getByRole('button', { name: 'Salvar ficha do cliente' }))
  await waitFor(() => expect(fetch.mock.calls.some(([url]) => url.endsWith('/profile'))).toBe(true))
  const save = fetch.mock.calls.find(([url]) => url.endsWith('/profile'))!
  const body = JSON.parse(save[1].body)
  expect(body.contactEmail).toBe('financeiro@example.invalid'); expect(body.priceCents).toBe(29700)
  expect(body).not.toHaveProperty('email'); expect(body).not.toHaveProperty('password')
})
it('requires a reason before confirming suspension and sends only the explicit access change', async () => {
  const { fetch } = fixture(); render(<PlatformClientDetails clinic={clinic} onClose={vi.fn()} onChanged={vi.fn()} />)
  await screen.findByLabelText('E-mail de contato')
  fireEvent.click(screen.getByRole('button', { name: 'Suspender acesso' }))
  const field = screen.getByLabelText('Motivo da alteração') as HTMLInputElement
  expect(field.required).toBe(true)
  fireEvent.change(field, { target: { value: 'Solicitação do cliente' } })
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar suspensão' }))
  await waitFor(() => expect(fetch.mock.calls.some(([url]) => url.endsWith('/access'))).toBe(true))
  const change = fetch.mock.calls.find(([url]) => url.endsWith('/access'))!
  expect(JSON.parse(change[1].body)).toEqual({ active: false, reason: 'Solicitação do cliente' })
})
