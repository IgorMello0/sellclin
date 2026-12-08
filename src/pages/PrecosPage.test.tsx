import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import PrecosPage from './PrecosPage'

vi.mock('@/components/SiteNavbar', () => ({ SiteNavbar: () => null }))
vi.mock('@/components/SiteFooter', () => ({ SiteFooter: () => null }))
afterEach(cleanup)

it('compares only plan differences and carries the selected billing cycle into signup', () => {
  render(<MemoryRouter><PrecosPage /></MemoryRouter>)
  const comparison = screen.getByRole('table')
  expect(within(comparison).getByRole('row', { name: /Clínicas 1 Até 3 Sem limite/ })).toBeTruthy()
  expect(within(comparison).getByRole('row', { name: /WhatsApp Oficial.*Incluído Incluído/ })).toBeTruthy()
  expect(within(comparison).queryByText('Dashboard')).toBeNull()
  const pro = screen.getByRole('link', { name: 'Escolher Pro' })
  expect(pro.getAttribute('href')).toBe('/cadastro?plan=pro&cycle=yearly')
  fireEvent.click(screen.getByRole('button', { name: 'Mensal' }))
  expect(pro.getAttribute('href')).toBe('/cadastro?plan=pro&cycle=monthly')
})
