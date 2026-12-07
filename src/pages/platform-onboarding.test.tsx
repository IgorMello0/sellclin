import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import FirstAccess from './FirstAccess'
import PlatformAdmin from './PlatformAdmin'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); sessionStorage.clear(); localStorage.clear(); window.history.replaceState({}, '', '/') })
const response = (data: unknown, pagination?: unknown) => Promise.resolve({ ok: true, status: 200, json: async () => ({ success: true, data, pagination }) })
describe('owner activation', () => {
  it('keeps the invited email fixed and activates with only the token and matching password', async () => {
    window.history.replaceState({}, '', '/primeiro-acesso?token=example-token')
    const fetch = vi.fn().mockImplementation((_url, options) => {
      const body = JSON.parse(options.body)
      return body.password ? response({ activated: true }) : response({ name: 'Ana', email: 'ana@example.invalid', companyName: 'Clínica Exemplo' })
    }); vi.stubGlobal('fetch', fetch)
    render(<FirstAccess />)
    const email = await screen.findByLabelText('Seu e-mail de acesso') as HTMLInputElement
    expect(email.readOnly).toBe(true); expect(email.value).toBe('ana@example.invalid')
    fireEvent.change(screen.getByLabelText('Crie sua senha'), { target: { value: 'New-password' } })
    fireEvent.change(screen.getByLabelText('Confirme sua senha'), { target: { value: 'Different' } })
    fireEvent.click(screen.getByRole('button', { name: 'Criar senha e ativar acesso' }))
    expect(screen.getByRole('alert').textContent).toContain('iguais'); expect(fetch).toHaveBeenCalledTimes(1)
    fireEvent.change(screen.getByLabelText('Confirme sua senha'), { target: { value: 'New-password' } })
    fireEvent.click(screen.getByRole('button', { name: 'Criar senha e ativar acesso' }))
    await screen.findByText('Seu acesso está pronto!')
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ token: 'example-token', password: 'New-password' })
    expect(window.location.search).toBe('')
    expect(screen.getByRole('link', { name: 'Entrar na SellClin' }).getAttribute('href')).toBe('/entrar')
  })
  it('shows a useful recovery message for invalid invitations and does not show a password form', async () => {
    window.history.replaceState({}, '', '/primeiro-acesso?token=expired')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 400, json: async () => ({ error: { message: 'Convite expirado. Solicite um novo envio.' } }) }))
    render(<FirstAccess />)
    expect((await screen.findByRole('alert')).textContent).toContain('Solicite um novo envio')
    expect(screen.queryByLabelText('Crie sua senha')).toBeNull()
  })
})
it('keeps the internal session separate, creates a manual clinic and handles mail failure without duplicating it', async () => {
  localStorage.setItem('token', 'clinic-session')
  const fetch = vi.fn().mockImplementation((url: string, options: RequestInit) => {
    if (url.endsWith('/login')) return response({ token: 'platform-session' })
    if (options.method === 'POST') return response({ id: 44, emailSent: false })
    return response([], { total: 0, page: 1, pageSize: 20 })
  }); vi.stubGlobal('fetch', fetch)
  render(<PlatformAdmin />)
  fireEvent.change(screen.getByLabelText('E-mail da equipe SellClin'), { target: { value: 'staff@example.invalid' } })
  fireEvent.change(screen.getByLabelText('Senha'), { target: { value: 'Internal-password' } })
  fireEvent.click(screen.getByRole('button', { name: 'Entrar na administração' }))
  await screen.findByRole('heading', { name: 'Clínicas e acessos' })
  expect(localStorage.getItem('token')).toBe('clinic-session')
  expect(sessionStorage.getItem('sellclin-platform-session')).toBe('platform-session')
  fireEvent.click(screen.getByRole('button', { name: 'Novo cliente' }))
  for (const [label, value] of [['Nome da clínica', 'Clínica Exemplo'], ['Nome do proprietário', 'Ana'], ['E-mail de acesso do proprietário', 'ana@example.invalid'], ['Acesso liberado até', '2099-12-31']]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } })
  }
  fireEvent.click(screen.getByRole('button', { name: 'Criar clínica e enviar primeiro acesso' }))
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('não cadastre a clínica novamente'))
  const creation = fetch.mock.calls.find(([url, options]) => url.endsWith('/clinics') && options.method === 'POST')!
  expect(JSON.parse(creation[1].body)).toMatchObject({ email: 'ana@example.invalid', planCode: 'start', accessEndsAt: '2100-01-01T02:59:59.999Z' })
  expect(creation[1].headers.Authorization).toBe('Bearer platform-session')
  fireEvent.click(screen.getByRole('button', { name: 'Sair' }))
  expect(sessionStorage.getItem('sellclin-platform-session')).toBeNull()
  expect(localStorage.getItem('token')).toBe('clinic-session')
})
