import { FormEvent, ReactNode, useCallback, useEffect, useState } from 'react'
import { Loader2, LogOut, Mail, Plus, Search, ShieldCheck, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ManualClinic, PlatformClinic, platformRequest, platformSession } from '@/lib/platform-api'
import PlatformClientDetails from '@/components/platform/PlatformClientDetails'

const planNames: Record<string, string> = { start: 'Start', pro: 'Pro', enterprise: 'Enterprise' }
const dateLabel = (date: string | null) => date ? new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo' }).format(new Date(date)) : 'Sem data'
const dateValue = (date: string | null) => date ? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(date)) : ''
function Field({ label, id, children }: { label: string; id: string; children: ReactNode }) {
  return <div className="space-y-2"><label htmlFor={id} className="text-sm font-medium text-slate-800">{label}</label>{children}</div>
}
const selectClass = 'h-11 w-full rounded-md border border-slate-300 bg-white px-3 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-500'
export default function PlatformAdmin() {
  const [authorized, setAuthorized] = useState(false)
  const [checking, setChecking] = useState(Boolean(platformSession.get()))
  const [email, setEmail] = useState(''), [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false), [loading, setLoading] = useState(false)
  const [notice, setNotice] = useState(''), [error, setError] = useState('')
  const [clinics, setClinics] = useState<PlatformClinic[]>([])
  const [total, setTotal] = useState(0), [page, setPage] = useState(1)
  const [search, setSearch] = useState(''), [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const [summary, setSummary] = useState({ all: 0, expiring: 0, expired: 0, suspended: 0 })
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [selectedClinic, setSelectedClinic] = useState<PlatformClinic | null>(null)
  const [formOpen, setFormOpen] = useState(false), [editing, setEditing] = useState<PlatformClinic | null>(null)
  const [form, setForm] = useState({ companyName: '', ownerName: '', email: '', phone: '', planCode: 'start', billingCycle: 'monthly', endDate: '' })
  const logout = useCallback(() => { platformSession.clear(); setAuthorized(false); setClinics([]); setFormOpen(false); setSelectedId(null); setSelectedClinic(null); setPassword('') }, [])
  useEffect(() => {
    const meta = document.createElement('meta'); meta.name = 'robots'; meta.content = 'noindex,nofollow'; document.head.append(meta)
    if (platformSession.get()) platformRequest('/me').then(() => setAuthorized(true)).catch(() => logout()).finally(() => setChecking(false))
    return () => meta.remove()
  }, [logout])
  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [result, totals] = await Promise.all([
        platformRequest<PlatformClinic[]>(`/clinics?page=${page}&search=${encodeURIComponent(query)}&filter=${filter}`),
        platformRequest<typeof summary>(`/clinics/summary?search=${encodeURIComponent(query)}`),
      ])
      setClinics(result.data); setTotal(result.pagination?.total || 0)
      setSummary(totals.data)
      setSelectedClinic(previous => result.data.find(c => c.id === previous?.id) || previous)
    } catch (e) { setError(e instanceof Error ? e.message : 'Não foi possível carregar.'); if (!platformSession.get()) logout() }
    finally { setLoading(false) }
  }, [page, query, filter, logout])
  useEffect(() => { if (authorized) void load() }, [authorized, load])
  async function login(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError('')
    try { const result = await platformRequest<{ token: string }>('/login', { email, password }); platformSession.set(result.data.token); setPassword(''); setAuthorized(true) }
    catch (e) { setError(e instanceof Error ? e.message : 'Não foi possível entrar.') }
    finally { setBusy(false) }
  }
  function openForm(clinic?: PlatformClinic) {
    setEditing(clinic || null); setError(''); setNotice('')
    setForm({ companyName: clinic?.name || '', ownerName: '', email: '', phone: '',
      planCode: clinic?.subscription?.planCode || 'start', billingCycle: clinic?.subscription?.billingCycle || 'monthly', endDate: dateValue(clinic?.subscription?.accessEndsAt || null) })
    setFormOpen(true)
  }
  async function save(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(''); setNotice('')
    try {
      const subscription = { planCode: form.planCode, billingCycle: form.billingCycle, accessEndsAt: new Date(`${form.endDate}T23:59:59.999-03:00`).toISOString() }
      if (editing) {
        await platformRequest(`/clinics/${editing.id}/subscription`, subscription, 'PATCH')
        setNotice(`Plano e validade de ${editing.name} atualizados.`)
      } else {
        const input: ManualClinic = { ...subscription, companyName: form.companyName, ownerName: form.ownerName, email: form.email, phone: form.phone }
        const result = await platformRequest<{ emailSent: boolean }>('/clinics', input)
        setNotice(result.data.emailSent ? 'Clínica criada. O convite de primeiro acesso foi enviado ao responsável.' : 'Clínica criada, mas o e-mail não foi enviado. Use “Reenviar convite” na lista; não cadastre a clínica novamente.')
      }
      setFormOpen(false); setEditing(null); await load()
    } catch (e) { setError(e instanceof Error ? e.message : 'Não foi possível salvar.'); if (!platformSession.get()) logout() }
    finally { setBusy(false) }
  }
  async function resend(clinic: PlatformClinic) {
    setBusy(true); setError(''); setNotice('')
    try { await platformRequest(`/clinics/${clinic.id}/first-access`, {}); setNotice(`Novo convite enviado para ${clinic.owner?.email}. O link anterior foi invalidado.`); await load() }
    catch (e) { setError(e instanceof Error ? e.message : 'Não foi possível reenviar.'); if (!platformSession.get()) logout() }
    finally { setBusy(false) }
  }
  const update = (name: keyof typeof form, value: string) => setForm(previous => ({ ...previous, [name]: value }))
  if (checking) return <main className="min-h-screen flex items-center justify-center bg-slate-50" role="status"><Loader2 className="mr-2 animate-spin" />Conferindo acesso interno…</main>
  if (!authorized) return <main className="min-h-screen bg-slate-50 px-5 py-12 flex items-center justify-center text-slate-900"><form onSubmit={login} className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 space-y-5">
    <ShieldCheck className="h-8 w-8 text-orange-600" /><div><h1 className="text-2xl font-bold text-[#0b1f44]">Administração SellClin</h1><p className="mt-3 text-sm leading-6 text-slate-600">Acesso exclusivo da equipe SellClin para gerenciar contratações e primeiro acesso.</p></div>
    <Field id="platform-email" label="E-mail da equipe SellClin"><Input id="platform-email" type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} /></Field>
    <Field id="platform-password" label="Senha"><Input id="platform-password" type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} /></Field>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}<Button disabled={busy} className="w-full">{busy ? 'Entrando…' : 'Entrar na administração'}</Button><p className="text-xs leading-5 text-slate-600">O cargo de administrador de uma clínica não libera este painel.</p>
  </form></main>
  return <main className="min-h-screen bg-slate-50 text-slate-900">
    <header className="border-b border-slate-200 bg-white"><div className="mx-auto max-w-7xl flex items-center justify-between gap-4 px-5 py-5 sm:px-8"><div className="flex items-center gap-3"><ShieldCheck className="h-6 w-6 text-orange-600" /><span className="font-bold text-[#0b1f44]">SellClin <span className="font-normal text-slate-600">/ Administração interna</span></span></div><Button variant="outline" onClick={logout}><LogOut className="mr-2 h-4 w-4" />Sair</Button></div></header>
    <div className="mx-auto max-w-7xl px-5 py-8 sm:px-8 sm:py-12">
      <div className="flex flex-wrap items-start justify-between gap-5"><div><h1 className="text-3xl font-bold text-[#0b1f44]">Clínicas e acessos</h1><p className="mt-3 max-w-2xl text-sm leading-6 text-slate-600">Cadastre contratações, envie o primeiro acesso e mantenha a validade dos planos manuais.</p></div><Button onClick={() => openForm()} disabled={busy}><Plus className="mr-2 h-4 w-4" />Novo cliente</Button></div>
      <div aria-live="polite">{notice && <p role="status" className="mt-6 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">{notice}</p>}{error && <p role="alert" className="mt-6 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">{error}</p>}</div>
      <div className="mt-8 grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Filtrar por situação da contratação">{([
        ['all', 'Todas as clínicas'], ['expiring', 'Vencendo em 7 dias'], ['expired', 'Validade vencida'], ['suspended', 'Suspensas'],
      ] as const).map(([key, label]) => <button key={key} type="button" aria-pressed={filter === key} onClick={() => { setFilter(key); setPage(1) }} className={`rounded-xl border p-4 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-500 ${filter === key ? 'border-[#0b1f44] bg-[#0b1f44] text-white' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'}`}><span className="block text-xs sm:text-sm">{label}</span><strong className="mt-2 block text-2xl tabular-nums">{summary[key] ?? 0}</strong></button>)}</div>
      <p className="mt-3 text-xs leading-5 text-slate-600">Os vencimentos consideram a validade própria de cada contratação. Uma unidade pode estar coberta por outro plano Pro ou Enterprise ativo do mesmo proprietário.</p>
      {selectedId && selectedClinic && <PlatformClientDetails key={selectedId} clinic={selectedClinic} onClose={() => { setSelectedId(null); setSelectedClinic(null) }} onChanged={load} />}
      {formOpen && <section className="mt-8 rounded-2xl border border-slate-200 bg-white p-5 sm:p-7" aria-labelledby="client-form-title"><div className="flex items-start justify-between gap-4"><div><h2 id="client-form-title" className="text-xl font-semibold">{editing ? `Atualizar plano · ${editing.name}` : 'Cadastrar clínica e proprietário'}</h2><p className="mt-2 text-sm text-slate-600">Libere o período contratado após conferir o pagamento. Não há cobrança automática.</p></div><Button variant="ghost" size="icon" disabled={busy} onClick={() => setFormOpen(false)} aria-label="Fechar cadastro"><X className="h-5 w-5" /></Button></div>
        <form onSubmit={save} className="mt-6 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
          {!editing && <><Field id="clinic-name" label="Nome da clínica"><Input id="clinic-name" required minLength={2} maxLength={160} value={form.companyName} onChange={e => update('companyName', e.target.value)} /></Field><Field id="owner-name" label="Nome do proprietário"><Input id="owner-name" required minLength={2} maxLength={160} value={form.ownerName} onChange={e => update('ownerName', e.target.value)} /></Field><Field id="owner-email" label="E-mail de acesso do proprietário"><Input id="owner-email" type="email" required maxLength={254} value={form.email} onChange={e => update('email', e.target.value)} /></Field><Field id="owner-phone" label="Telefone (opcional)"><Input id="owner-phone" type="tel" maxLength={40} value={form.phone} onChange={e => update('phone', e.target.value)} /></Field></>}
          <Field id="manual-plan" label="Plano contratado"><select id="manual-plan" className={selectClass} value={form.planCode} onChange={e => update('planCode', e.target.value)}>{Object.entries(planNames).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></Field>
          <Field id="manual-cycle" label="Periodicidade contratada"><select id="manual-cycle" className={selectClass} value={form.billingCycle} onChange={e => update('billingCycle', e.target.value)}><option value="monthly">Mensal</option><option value="yearly">Anual</option></select></Field>
          <Field id="manual-end" label="Acesso liberado até"><Input id="manual-end" type="date" required min={dateValue(new Date().toISOString())} value={form.endDate} onChange={e => update('endDate', e.target.value)} /></Field>
          <div className="md:col-span-2 lg:col-span-3"><p className="mb-5 text-xs text-slate-600">Validade até o final do dia escolhido, no horário de Brasília. O cliente define a própria senha pelo convite.</p><div className="flex flex-wrap gap-3"><Button disabled={busy}>{busy ? 'Salvando…' : editing ? 'Salvar plano e validade' : 'Criar clínica e enviar primeiro acesso'}</Button><Button type="button" variant="outline" disabled={busy} onClick={() => setFormOpen(false)}>Cancelar</Button></div></div>
        </form></section>}
      <section className="mt-8 rounded-2xl border border-slate-200 bg-white" aria-label="Clínicas cadastradas">
        <div className="flex flex-wrap justify-between items-center gap-4 border-b border-slate-200 p-5"><p className="text-sm font-medium">{total} {total === 1 ? 'clínica cadastrada' : 'clínicas cadastradas'}</p><form className="flex w-full gap-2 sm:w-auto" onSubmit={e => { e.preventDefault(); setPage(1); setQuery(search.trim()) }}><Input aria-label="Buscar clínica ou e-mail" placeholder="Clínica ou e-mail do responsável" value={search} onChange={e => setSearch(e.target.value)} className="sm:w-72" /><Button variant="outline" type="submit" aria-label="Buscar clínicas"><Search className="h-4 w-4" /></Button></form></div>
        {loading ? <p role="status" className="p-8 flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" />Carregando clínicas…</p> : !clinics.length ? <div className="p-10 text-center"><h2 className="font-semibold">{query ? 'Nenhuma clínica encontrada' : 'Tudo pronto para cadastrar o primeiro cliente'}</h2><p className="mt-2 text-sm text-slate-600">{query ? 'Tente outro nome ou e-mail.' : 'Use “Novo cliente” para cadastrar a contratação e enviar o acesso.'}</p></div> : <ul className="divide-y divide-slate-200">{clinics.map(clinic => {
          const pending = ['pending', 'expired', 'not_sent'].includes(clinic.activation)
          return <li key={clinic.id} className="grid items-start gap-5 p-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)_auto]">
            <div className="min-w-0"><h2 className="font-semibold break-words">{clinic.name}</h2><p className="mt-1 text-sm text-slate-600">{clinic.owner?.name || 'Sem proprietário'}</p><p className="mt-1 text-sm break-all text-slate-600">{clinic.owner?.email}</p>{!clinic.isActive && <p className="mt-2 text-xs text-red-700">Clínica inativa</p>}</div>
            <div className="text-sm"><p className="font-medium">{planNames[clinic.subscription?.planCode || ''] || 'Sem plano'} <span className="font-normal text-slate-600">· {clinic.subscription?.accessSource === 'manual' ? 'Manual' : 'Outro fluxo'}</span></p><p className="mt-1 text-slate-600">Até {dateLabel(clinic.subscription?.accessEndsAt || null)}</p><p className={`mt-2 text-xs font-medium ${clinic.subscription?.status === 'active' ? 'text-emerald-700' : 'text-amber-800'}`}>{({ active: 'Plano ativo', expired: 'Acesso vencido', trialing: 'Em teste', payment_pending: 'Pagamento pendente', canceled: 'Cancelado', suspended: 'Suspenso' } as Record<string, string>)[clinic.subscription?.status || ''] || 'Verificar assinatura'}</p>{clinic.subscription?.coveredBySharedPlan && <p className="mt-1 text-xs text-slate-600">Coberta pelo plano de outra unidade do proprietário.</p>}</div>
            <div className="text-sm"><p className={`font-medium ${clinic.activation === 'active' ? 'text-emerald-700' : 'text-amber-800'}`}>{{ active: 'Acesso ativado', pending: 'Aguardando primeiro acesso', expired: 'Convite expirado', not_sent: 'Convite não enviado', unverified: 'E-mail não verificado' }[clinic.activation]}</p>{clinic.inviteExpiresAt && <p className="mt-1 text-xs text-slate-600">Convite válido até {dateLabel(clinic.inviteExpiresAt)}</p>}</div>
            <div className="flex flex-wrap gap-2 lg:justify-end"><Button variant="outline" size="sm" onClick={() => { setSelectedId(clinic.id); setSelectedClinic(clinic); setFormOpen(false) }}>Detalhes do cliente</Button>{pending && clinic.isActive && <Button variant="outline" size="sm" disabled={busy} onClick={() => resend(clinic)}><Mail className="mr-2 h-4 w-4" />Reenviar convite</Button>}{clinic.subscription?.accessSource === 'manual' && <Button variant="outline" size="sm" disabled={busy} onClick={() => openForm(clinic)}>Plano e validade</Button>}</div>
          </li>
        })}</ul>}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 p-5 text-sm text-slate-600"><span>Página {page} de {Math.max(1, Math.ceil(total / 20))}</span><div className="flex gap-2"><Button variant="outline" size="sm" disabled={loading || page === 1} onClick={() => setPage(p => p - 1)}>Anterior</Button><Button variant="outline" size="sm" disabled={loading || page * 20 >= total} onClick={() => setPage(p => p + 1)}>Próxima</Button></div></div>
      </section>
      <p className="mt-6 text-xs leading-5 text-slate-600">Esta área administra contratações e acessos. Não dá acesso a prontuários, conversas ou dados de pacientes.</p>
    </div>
  </main>
}
