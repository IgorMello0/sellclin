import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import AgendaRulesDialog from '../AgendaRulesDialog'
import { appointmentsApi } from '@/lib/api'

vi.mock('@/lib/api', () => ({ appointmentsApi: {
  getBookingSetup: vi.fn(), saveBookingRules: vi.fn(async data => ({ success: true, data })),
} }))
afterEach(() => { cleanup(); vi.clearAllMocks() })

it('confirms owner days once without requiring a team, and keeps clinic hours dynamic', async () => {
  const data = { soleProvider: { id: 7, name: 'Titular' }, services: [], specialists: [], rules: null }
  vi.mocked(appointmentsApi.getBookingSetup).mockResolvedValue({ success: true, data })
  render(<AgendaRulesDialog businessHours={{ openHour: '08:00', closeHour: '19:00' }} />)
  fireEvent.click(screen.getByText('Horários e disponibilidade'))
  fireEvent.click(await screen.findByRole('button', { name: 'Sábado' }))
  expect(screen.queryByText('Quem atende cada serviço')).toBeNull()
  fireEvent.click(screen.getByText('Salvar disponibilidade'))
  await screen.findByText('Disponibilidade salva.')
  const rules = vi.mocked(appointmentsApi.saveBookingRules).mock.calls[0][0]
  expect(rules).toMatchObject({ ownerSchedule: { professionalId: 7, days: [1,2,3,4,5,6], includeUnlisted: true } })
  fireEvent.click(screen.getByLabelText('Fechar'))
  vi.mocked(appointmentsApi.getBookingSetup).mockResolvedValue({ success: true, data: { ...data, rules } })
  fireEvent.click(screen.getByText('Horários e disponibilidade'))
  expect((await screen.findByRole('button', { name: 'Sábado' })).getAttribute('aria-pressed')).toBe('true')
  expect((screen.getByText('Salvar disponibilidade') as HTMLButtonElement).disabled).toBe(true)
})
