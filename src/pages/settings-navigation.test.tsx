import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { ScrollToTop } from '@/components/ScrollToTop';
const auth = vi.hoisted(() => ({ role: 'profissional', grants: [] as string[] }));
vi.mock('@/contexts/AuthContext',()=>({useAuth:()=>({
  professional:{id:'1',role:auth.role, companyId:4},
  hasPermission:(_module:string, key:string)=> auth.grants.includes(key),
  hasModuleAccess:()=>false,
})}));
vi.mock('@/pages/Profile',()=>({default:function ProfileMock(){const navigate=useNavigate();return <button onClick={()=>navigate('/configuracoes?tab=seguranca')}>Atalho de senha</button>}}));
vi.mock('@/pages/settings/CadenceSettingsView', () => ({ default: () => <p>Editor de cadências</p> }));
import Settings from './Settings';
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it('switches from the profile shortcut to security without reloading the page',async()=>{
 render(<MemoryRouter initialEntries={['/configuracoes?tab=perfil']}><Settings/></MemoryRouter>);
 fireEvent.click(screen.getByRole('button',{name:'Atalho de senha'}));
 expect(await screen.findByLabelText('Senha Atual')).toBeTruthy();
 expect(screen.queryByRole('button',{name:'Atalho de senha'})).toBeNull();
});

it('preserves scroll when switching sections from the selector or sidebar', async () => {
  const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  render(<MemoryRouter initialEntries={['/configuracoes?tab=seguranca']}><ScrollToTop /><Settings /></MemoryRouter>);
  const selector = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Seção de configurações' });
  expect(selector.value).toBe('security');
  expect(await screen.findByLabelText('Senha Atual')).toBeTruthy();
  expect(scrollTo).toHaveBeenCalledOnce();
  scrollTo.mockClear();

  fireEvent.change(selector, { target: { value: 'profile' } });

  expect(await screen.findByRole('button', { name: 'Atalho de senha' })).toBeTruthy();
  expect(selector.value).toBe('profile');
  fireEvent.click(screen.getByRole('button', { name: /^Segurança/ }));
  expect(await screen.findByLabelText('Senha Atual')).toBeTruthy();
  expect(scrollTo).not.toHaveBeenCalled();
});

it('shows only the delegated clinic settings for a team member', async () => {
  auth.role = 'admin';
  auth.grants = ['gerenciarCadencias'];
  render(<MemoryRouter initialEntries={['/configuracoes?tab=cadencia']}><Settings /></MemoryRouter>);
  expect(await screen.findByText('Editor de cadências')).toBeTruthy();
  for (const label of ['Equipe', 'Serviços', 'Cargos', 'Planos e Cobrança']) {
    expect(screen.queryByRole('button', { name: new RegExp('^' + label) })).toBeNull();
    expect(screen.queryByRole('option', { name: label })).toBeNull();
  }
});

it('does not open clinic settings from a direct URL for an administrator without the grant', () => {
  auth.role = 'admin';
  auth.grants = [];
  render(<MemoryRouter initialEntries={['/configuracoes?tab=equipe']}><Settings /></MemoryRouter>);
  expect(screen.getByRole('button', { name: 'Atalho de senha' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^Equipe/ })).toBeNull();
});

it('redirects the old billing tab to the subscription on the profile', async () => {
  function CurrentLocation() {
    const location = useLocation();
    return <output>{location.search + location.hash}</output>;
  }
  render(<MemoryRouter initialEntries={['/configuracoes?tab=planos&billing=addon-success']}>
    <Settings /><CurrentLocation />
  </MemoryRouter>);
  expect(await screen.findByText('?tab=perfil&billing=addon-success#assinatura')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^Planos e Cobrança/ })).toBeNull();
});
