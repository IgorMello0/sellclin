// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import { contactDisplay } from '../lib/contact-display';
import { loadAllPages } from '../lib/funnel';

it('preserves the SDR on edit and restores automatic assignment for a new lead', async () => {
  const source = fs.readFileSync(new URL('./Leads.tsx', import.meta.url), 'utf8');
  const start = source.indexOf('  const handleOpenDialog =');
  const end = source.indexOf('  const confirmDelete =', start);
  const api = { update: vi.fn().mockResolvedValue({ success: true }), create: vi.fn().mockResolvedValue({ success: true }) };
  const context = vm.createContext({
    individual: false, professional: { id: '1' }, formData: {}, editingLead: null, leadsApi: api,
    setFormData: (value: unknown) => { context.formData = value; },
    setEditingLead: (value: unknown) => { context.editingLead = value; },
    setIsDialogOpen: vi.fn(), toast: vi.fn(), loadLeads: vi.fn(),
  });
  vm.runInContext(stripTypeScriptTypes(source.slice(start, end)) + '\nglobalThis.open = handleOpenDialog; globalThis.save = handleSave;', context);
  const lead = { id: 9, name: 'Teste', phone: '11999990000', value: 100, origin: 'Direto', sdrId: 42 };
  context.open(lead);
  await context.save();
  expect(api.update).toHaveBeenLastCalledWith(9, expect.objectContaining({ sdrId: 42 }));
  context.open({ ...lead, sdrId: null });
  await context.save();
  expect(api.update).toHaveBeenLastCalledWith(9, expect.objectContaining({ sdrId: null }));
  context.open();
  expect(context.formData.sdrId).toBe('random');
  Object.assign(context.formData, { name: 'Novo', phone: '11999990000' });
  await context.save();
  expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ sdrId: 'random' }));
  context.open();
  Object.assign(context.formData, { name: 'Sem telefone', phone: '' });
  await context.save();
  expect(api.create).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'Sem telefone', phone: null }));
  context.open({ ...lead, phone: null });
  await context.save();
  expect(api.update).toHaveBeenLastCalledWith(9, expect.objectContaining({ phone: null }));
});

// Execute the actual page loaders with simulated APIs; never connect to a database.
const cases = [
  ['Clients', 'loadClients', '  // Recarregar quando searchQuery', 'clientsApi', 'setClients'],
  ['Leads', 'loadLeads', '  const loadServices', 'leadsApi', 'setLeads'],
  ['Appointments', 'loadAppointments', '  const loadProfessionals', 'appointmentsApi', 'setAppointments'],
  ['Campaigns', 'loadCampaigns', '  useEffect(() => {', 'campaignsApi', 'setCampaigns'],
] as const;

function setup([page, name, end, api, setter]: typeof cases[number], getAll: any) {
  const source = fs.readFileSync(new URL(`./${page}.tsx`, import.meta.url), 'utf8').replace(/\r/g, '');
  const start = source.indexOf(`  const ${name} =`);
  const finish = source.indexOf(end, start);
  if (start < 0 || finish < 0) throw new Error(`Loader not found: ${page}`);
  const state = { items: [] as any[], loading: false };
  const toast = vi.fn();
  const context = vm.createContext({
    contactDisplay, loadAllPages, listRequest: { current: 0 }, professional: { id: 1 }, searchQuery: 'Teste', selectedProfFilter: '7',
    professionalsList: [{ id: 7, _selectionKey: '7', _isUsuario: false }],
    [api]: { getAll }, [setter]: (items: any[]) => { state.items = items; }, setIsLoading: (value: boolean) => { state.loading = value; },
    toast, console, useCallback: (fn: any) => fn, parseISO: (s: string) => new Date(s), format: () => '10:00',
  });
  vm.runInContext(stripTypeScriptTypes(source.slice(start, finish)) + `\nglobalThis.load = ${name};`, context);
  return { load: context.load as () => Promise<void>, state, toast, source };
}

describe.each(cases)('%s pagination', (...args) => {
  const entry = args as unknown as typeof cases[number];
  it('loads the final record beyond every previous cap and preserves query filters', async () => {
    const all = Array.from({ length: 1201 }, (_, i) => ({ id: i + 1, name: `Teste ${i + 1}`, createdAt: '2026-09-01', startTime: '2026-09-01T10:00Z', endTime: '2026-09-01T11:00Z' }));
    const getAll = vi.fn(async (params: any) => ({ success: true, data: all.slice((params.page - 1) * params.pageSize, params.page * params.pageSize), pagination: { page: params.page, pageSize: params.pageSize, total: all.length } }));
    const page = setup(entry, getAll);
    await page.load();
    expect(page.state.items).toHaveLength(1201); expect(page.state.items.at(-1).id).toBe(1201);
    expect(getAll.mock.calls.map(([p]) => p.page)).toEqual([1, 2, 3]);
    for (const [params] of getAll.mock.calls) {
      if (entry[0] === 'Clients' || entry[0] === 'Leads') expect(params.search).toBe('Teste');
      if (entry[0] === 'Appointments') expect(params.professionalId).toBe(7);
    }
    if (entry[0] === 'Clients' || entry[0] === 'Leads') {
      const entity = entry[0];
      for (const itemsPerPage of [20, 50, 100]) {
        const context = vm.createContext({ [`filtered${entity}`]: page.state.items, itemsPerPage, currentPage: Math.ceil(1201 / itemsPerPage) });
        const a = page.source.indexOf('  const totalPages ='), b = page.source.indexOf('\n', page.source.indexOf(`  const paginated${entity} =`, a));
        vm.runInContext(page.source.slice(a, b) + `\nglobalThis.lastPage = paginated${entity};`, context);
        expect(context.lastPage.at(-1).id).toBe(1201);
      }
    }
  });
  it('reports failure instead of presenting a partial list as complete', async () => {
    const getAll = vi.fn().mockResolvedValueOnce({ success: true, data: [{ id: 1 }], pagination: { total: 2 } }).mockResolvedValueOnce({ success: false, error: { message: 'Page failed' } });
    const page = setup(entry, getAll);
    await page.load();
    expect(page.state.items).toEqual([]); expect(page.state.loading).toBe(false);
    expect(page.toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive' }));
  });
  it('ignores an older request that finishes after a newer one', async () => {
    let resolve!: (value: any) => void;
    const old = new Promise(done => { resolve = done; });
    const item = (id: number) => ({ id, createdAt: '2026-09-01', startTime: '2026-09-01T10:00Z', endTime: '2026-09-01T11:00Z' });
    const getAll = vi.fn().mockReturnValueOnce(old).mockResolvedValueOnce({ success: true, data: [item(2)], pagination: { total: 1 } });
    const page = setup(entry, getAll);
    const pending = page.load(); await page.load();
    resolve({ success: true, data: [item(1)], pagination: { total: 1 } }); await pending;
    expect(page.state.items[0].id).toBe(2);
  });
});
