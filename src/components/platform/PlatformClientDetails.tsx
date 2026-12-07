import { FormEvent, useCallback, useEffect, useRef, useState } from 'react'
import { Copy, Loader2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { PlatformClinic, PlatformDetails, platformRequest } from '@/lib/platform-api'
import { dateLabel, dateValue, endOfDay, implementationNames, methodNames, moneyLabel, parseMoney, planNames, whatsappSummary } from '@/lib/platform-format'

const selectClass = 'h-11 w-full rounded-md border border-slate-300 bg-white px-3 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-500'
const textAreaClass = 'min-h-28 w-full rounded-md border border-slate-300 bg-white p-3 text-sm leading-6 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-500'
function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return <div className="space-y-2"><label htmlFor={id} className="text-sm font-medium">{label}</label>{children}</div>
}
const eventNames: Record<string, string> = { created: 'Contratação criada', invite_sent: 'Primeiro acesso enviado', subscription_updated: 'Plano ou validade alterados', payment_recorded: 'Pagamento registrado e acesso renovado', profile_updated: 'Ficha da contratação atualizada', suspended: 'Acesso suspenso', reactivated: 'Clínica reativada' }

export default function PlatformClientDetails({ clinic, onClose, onChanged }: { clinic: PlatformClinic; onClose: () => void; onChanged: () => Promise<void> }) {
  const [data, setData] = useState<PlatformDetails | null>(null)
  const initialized = useRef(false)
  const headingRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true })
    headingRef.current?.scrollIntoView?.({ block: 'start', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }, [])
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false)
  const [tab, setTab] = useState<'profile' | 'payments' | 'history'>('profile')
  const [page, setPage] = useState(1), [error, setError] = useState(''), [notice, setNotice] = useState('')
  const [accessOpen, setAccessOpen] = useState(false), [reason, setReason] = useState('')
  const [messageOpen, setMessageOpen] = useState(false)
  const [profile, setProfile] = useState({ contactName: '', contactEmail: '', contactPhone: '', price: '', implementation: 'not_started', notes: '' })
  const [paymentOpen, setPaymentOpen] = useState(false)
  const newPayment = () => ({ requestId: crypto.randomUUID(), amount: '', date: dateValue(new Date().toISOString()), method: 'pix', reference: '', notes: '',
    planCode: clinic.subscription?.planCode || 'start', billingCycle: clinic.subscription?.billingCycle || 'monthly', end: '' })
  const [payment, setPayment] = useState(newPayment)
  const load = useCallback(async (initialize = false) => {
    setLoading(true)
    try {
      const result = await platformRequest<PlatformDetails>(`/clinics/${clinic.id}?page=${page}`)
      setData(result.data)
      if (initialize && !initialized.current) {
        initialized.current = true
        const p = result.data.company.platformProfile
        setProfile({ contactName: p?.contactName || result.data.company.owner?.name || '', contactEmail: p?.contactEmail || result.data.company.owner?.email || '',
          contactPhone: p?.contactPhone || result.data.company.owner?.phone || '', price: p?.priceCents != null ? (p.priceCents / 100).toFixed(2).replace('.', ',') : '',
          implementation: p?.implementation || 'not_started', notes: p?.notes || '' })
      }
    } catch (e) { setError(e instanceof Error ? e.message : 'Não foi possível abrir a ficha.') }
    finally { setLoading(false) }
  }, [clinic.id, page])
  useEffect(() => { void load(page === 1) }, [load, page])
  async function saveProfile(event: FormEvent) {
    event.preventDefault(); setError(''); setNotice(''); setBusy(true)
    try {
      await platformRequest(`/clinics/${clinic.id}/profile`, { contactName: profile.contactName || null, contactEmail: profile.contactEmail || null,
        contactPhone: profile.contactPhone || null, priceCents: profile.price ? parseMoney(profile.price) : null, implementation: profile.implementation, notes: profile.notes || null }, 'PUT')
      setNotice('Dados da contratação atualizados. O e-mail de login continua o mesmo.'); await load(); await onChanged()
    } catch (e) { setError(e instanceof Error ? e.message : 'Não foi possível salvar a ficha.') }
    finally { setBusy(false) }
  }
  async function registerPayment(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(''); setNotice('')
    try {
      await platformRequest(`/clinics/${clinic.id}/payments`, {
        requestId: payment.requestId, amountCents: parseMoney(payment.amount), paidAt: new Date(`${payment.date}T00:00:00-03:00`).toISOString(),
        method: payment.method, reference: payment.reference, notes: payment.notes, planCode: payment.planCode, billingCycle: payment.billingCycle, accessEndsAt: endOfDay(payment.end),
      })
      setNotice(data?.company.isActive ? 'Pagamento registrado e período de acesso renovado.' : 'Pagamento registrado. A clínica continua suspensa; use “Reativar” para liberar o acesso.')
      setPaymentOpen(false); await load(); await onChanged()
    } catch (e) { setError(e instanceof Error ? e.message : 'Não foi possível registrar o pagamento.') }
    finally { setBusy(false) }
  }
  async function changeAccess(event: FormEvent) {
    event.preventDefault(); if (!data) return
    setBusy(true); setError(''); setNotice('')
    try {
      const active = !data.company.isActive
      await platformRequest(`/clinics/${clinic.id}/access`, { active, reason }, 'PATCH')
      setNotice(active ? 'Clínica reativada. A validade do plano foi preservada; se estiver vencida, registre a renovação.' : 'Clínica suspensa. Os dados foram preservados.')
      setAccessOpen(false); setReason(''); await load(); await onChanged()
    } catch (e) { setError(e instanceof Error ? e.message : 'Não foi possível alterar o acesso.') }
    finally { setBusy(false) }
  }
  const summaryClinic = { ...clinic, platformProfile: data?.company.platformProfile || clinic.platformProfile,
    subscription: clinic.subscription && data?.company.subscription ? { ...clinic.subscription,
      planCode: data.company.subscription.planCode, billingCycle: data.company.subscription.billingCycle,
      accessEndsAt: data.company.subscription.accessSource === 'manual' ? data.company.subscription.manualAccessEndsAt : clinic.subscription.accessEndsAt,
    } : clinic.subscription }
  const message = whatsappSummary(summaryClinic)
  async function copyMessage() {
    setMessageOpen(true)
    try { await navigator.clipboard.writeText(message); setNotice('Resumo copiado. Revise os dados antes de enviar pelo WhatsApp.') }
    catch { setNotice('Selecione e copie o texto abaixo para enviar pelo WhatsApp.') }
  }
  return <section className="mt-8 rounded-2xl border border-slate-200 bg-white p-5 sm:p-7" aria-labelledby="detail-title">
    <div className="flex items-start justify-between gap-4"><div><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Ficha do cliente</p><h2 ref={headingRef} tabIndex={-1} id="detail-title" className="mt-2 scroll-mt-6 text-xl font-bold break-words">{clinic.name}</h2><p className="mt-2 text-sm text-slate-600">E-mail de acesso: {clinic.owner?.email || 'Não definido'}</p></div><Button variant="ghost" size="icon" aria-label="Fechar ficha do cliente" disabled={busy} onClick={onClose}><X className="h-5 w-5" /></Button></div>
    <div className="mt-5 flex flex-wrap gap-2"><Button variant="outline" size="sm" onClick={copyMessage}><Copy className="mr-2 h-4 w-4" />Resumo para WhatsApp</Button><Button variant={data?.company.isActive ? 'outline' : 'default'} size="sm" disabled={busy || !data} onClick={() => { setAccessOpen(!accessOpen); setError('') }}>{data?.company.isActive ? 'Suspender acesso' : 'Reativar clínica'}</Button></div>
    <div aria-live="polite">{notice && <p role="status" className="mt-4 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900">{notice}</p>}{error && <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}</div>
    {messageOpen && <div className="mt-5"><Field id="whatsapp-summary" label="Mensagem para revisar e copiar"><textarea id="whatsapp-summary" className={`${textAreaClass} min-h-64`} readOnly value={message} /></Field><p className="mt-2 text-xs text-slate-600">O texto não é enviado automaticamente e não inclui observações internas.</p></div>}
    {accessOpen && data && <form className="mt-5 rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-4" onSubmit={changeAccess}>
      <p className="text-sm text-amber-950">{data.company.isActive ? 'A clínica ficará indisponível para seus usuários. As demais clínicas do cliente continuam com seus próprios acessos.' : 'Reativar não estende o vencimento nem registra pagamento.'}</p>
      <Field id="access-reason" label="Motivo da alteração"><Input id="access-reason" required minLength={5} maxLength={500} value={reason} onChange={e => setReason(e.target.value)} /></Field>
      <div className="flex flex-wrap gap-2"><Button disabled={busy}>{busy ? 'Salvando…' : data.company.isActive ? 'Confirmar suspensão' : 'Confirmar reativação'}</Button><Button type="button" variant="outline" disabled={busy} onClick={() => setAccessOpen(false)}>Cancelar</Button></div>
    </form>}
    <div role="group" aria-label="Dados da contratação" className="mt-7 flex flex-wrap gap-2 border-b border-slate-200 pb-3">{([['profile', 'Contato e implantação'], ['payments', 'Pagamentos'], ['history', 'Histórico']] as const).map(([key, name]) => <Button key={key} aria-pressed={tab === key} variant={tab === key ? 'default' : 'ghost'} size="sm" onClick={() => { setTab(key); setPage(1) }}>{name}</Button>)}</div>
    {loading ? <p role="status" className="mt-6 flex items-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin" />Carregando ficha…</p> : data && <div className="mt-6">
      {tab === 'profile' && <form onSubmit={saveProfile} className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        <Field id="contract-contact" label="Contato da contratação"><Input id="contract-contact" maxLength={160} value={profile.contactName} onChange={e => setProfile({ ...profile, contactName: e.target.value })} /></Field>
        <Field id="contract-email" label="E-mail de contato"><Input id="contract-email" type="email" maxLength={254} value={profile.contactEmail} onChange={e => setProfile({ ...profile, contactEmail: e.target.value })} /></Field>
        <Field id="contract-phone" label="Telefone / WhatsApp"><Input id="contract-phone" type="tel" maxLength={40} value={profile.contactPhone} onChange={e => setProfile({ ...profile, contactPhone: e.target.value })} /></Field>
        <Field id="contract-price" label="Valor contratado por período (R$)"><Input id="contract-price" inputMode="decimal" placeholder="Ex.: 297,00" value={profile.price} onChange={e => setProfile({ ...profile, price: e.target.value })} /></Field>
        <Field id="implementation-status" label="Implantação"><select id="implementation-status" className={selectClass} value={profile.implementation} onChange={e => setProfile({ ...profile, implementation: e.target.value })}>{Object.entries(implementationNames).map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select></Field>
        <div className="sm:col-span-2 lg:col-span-3"><Field id="contract-notes" label="Observações internas da contratação"><textarea id="contract-notes" className={textAreaClass} maxLength={10000} value={profile.notes} onChange={e => setProfile({ ...profile, notes: e.target.value })} /></Field><p className="mt-2 text-xs text-slate-600">Anote combinados e pendências da implantação. Não use para dados de pacientes.</p></div>
        <div className="sm:col-span-2 lg:col-span-3"><Button disabled={busy}>{busy ? 'Salvando…' : 'Salvar ficha do cliente'}</Button></div>
      </form>}
      {tab === 'payments' && <>
        <div className="flex flex-wrap justify-between items-center gap-3"><div><h3 className="font-semibold">Pagamentos da SellClin</h3><p className="mt-2 text-sm text-slate-600">Recebimentos conferidos por vocês. Estes registros não entram no financeiro da clínica.</p></div>{data.company.subscription?.accessSource === 'manual' && <Button disabled={busy} onClick={() => { setPayment(newPayment()); setPaymentOpen(true); setNotice(''); setError('') }}>Registrar pagamento e renovar</Button>}</div>
        {paymentOpen && <form onSubmit={registerPayment} className="mt-5 grid gap-5 rounded-xl border border-slate-200 p-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field id="payment-amount" label="Valor recebido (R$)"><Input id="payment-amount" inputMode="decimal" required placeholder="Ex.: 297,00" value={payment.amount} onChange={e => setPayment({ ...payment, amount: e.target.value })} /></Field>
          <Field id="payment-date" label="Data do recebimento"><Input id="payment-date" type="date" required max={dateValue(new Date().toISOString())} value={payment.date} onChange={e => setPayment({ ...payment, date: e.target.value })} /></Field>
          <Field id="payment-method" label="Forma de pagamento"><select id="payment-method" className={selectClass} value={payment.method} onChange={e => setPayment({ ...payment, method: e.target.value })}>{Object.entries(methodNames).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></Field>
          <Field id="payment-plan" label="Plano do novo período"><select id="payment-plan" className={selectClass} value={payment.planCode} onChange={e => setPayment({ ...payment, planCode: e.target.value })}>{Object.entries(planNames).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></Field>
          <Field id="payment-cycle" label="Periodicidade"><select id="payment-cycle" className={selectClass} value={payment.billingCycle} onChange={e => setPayment({ ...payment, billingCycle: e.target.value })}><option value="monthly">Mensal</option><option value="yearly">Anual</option></select></Field>
          <Field id="payment-end" label="Novo acesso liberado até"><Input id="payment-end" type="date" required min={dateValue(new Date().toISOString())} value={payment.end} onChange={e => setPayment({ ...payment, end: e.target.value })} /></Field>
          <Field id="payment-reference" label="Identificação do recebimento (opcional)"><Input id="payment-reference" maxLength={160} value={payment.reference} onChange={e => setPayment({ ...payment, reference: e.target.value })} /></Field>
          <div className="sm:col-span-2"><Field id="payment-notes" label="Observação do pagamento (opcional)"><Input id="payment-notes" maxLength={1000} value={payment.notes} onChange={e => setPayment({ ...payment, notes: e.target.value })} /></Field></div>
          <p className="sm:col-span-2 lg:col-span-3 text-xs leading-5 text-slate-600">Validade atual: {dateLabel(data.company.subscription?.manualAccessEndsAt)}. Escolha um fim posterior a essa data. O registro confirma que vocês já conferiram o recebimento; não gera cobrança nem consulta o banco.</p>
          <div className="sm:col-span-2 lg:col-span-3 flex flex-wrap gap-2"><Button disabled={busy}>{busy ? 'Registrando…' : 'Confirmar pagamento e renovar'}</Button><Button type="button" variant="outline" disabled={busy} onClick={() => setPaymentOpen(false)}>Cancelar</Button></div>
        </form>}
        {!data.payments.length ? <p className="mt-6 text-sm text-slate-600">Nenhum pagamento registrado nesta página.</p> : <ul className="mt-5 divide-y divide-slate-200">{data.payments.map(p => <li key={p.id} className="py-4 text-sm"><div className="flex flex-wrap justify-between gap-2"><strong>{moneyLabel(p.amountCents)} · {methodNames[p.method] || p.method}</strong><span className="text-slate-600">Recebido em {dateLabel(p.paidAt)}</span></div><p className="mt-2 text-slate-600">Acesso até {dateLabel(p.accessEndsAt)} · registrado por {p.actor.name}</p>{p.reference && <p className="mt-1 break-words">Referência: {p.reference}</p>}{p.notes && <p className="mt-1 break-words">{p.notes}</p>}</li>)}</ul>}
      </>}
      {tab === 'history' && <><h3 className="font-semibold">Histórico da contratação</h3><p className="mt-2 text-sm text-slate-600">Alterações registradas com data e pessoa responsável.</p>{!data.events.length && <p className="mt-5 text-sm text-slate-600">Nenhuma alteração nesta página.</p>}<ol className="mt-5 divide-y divide-slate-200">{data.events.map(event => <li key={event.id} className="py-4 text-sm"><p className="font-semibold">{eventNames[event.kind] || 'Alteração da contratação'}</p><p className="mt-1 text-slate-600">{new Date(event.createdAt).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })} · {event.actor.name}</p>{event.data.reason && <p className="mt-2 break-words">Motivo: {event.data.reason}</p>}{event.data.amountCents != null && <p className="mt-2">{moneyLabel(event.data.amountCents)} · {methodNames[event.data.method] || event.data.method}</p>}{event.data.after?.accessEndsAt && <p className="mt-2">Validade: {dateLabel(event.data.before?.accessEndsAt)} → {dateLabel(event.data.after.accessEndsAt)}</p>}{event.data.after?.planCode && <p className="mt-1">Plano: {planNames[event.data.before?.planCode] || 'Anterior'} → {planNames[event.data.after.planCode]}</p>}{event.kind === 'profile_updated' && <p className="mt-2 text-slate-600">Contato, valor, implantação ou observações atualizados na ficha.</p>}</li>)}</ol>{page === 1 && data.legacy.length > 0 && <details className="mt-5 border-t border-slate-200 pt-4"><summary className="cursor-pointer text-sm font-medium">Registros técnicos anteriores</summary><ul className="mt-3 space-y-2 text-xs text-slate-600">{data.legacy.map(log => <li key={log.id}>{dateLabel(log.timestamp)} · {log.user.name} · {log.action.startsWith('PLATFORM_CREATE') ? 'Cadastro da clínica' : log.action.startsWith('PLATFORM_RENEW') ? 'Renovação manual' : 'Tentativa de envio de convite'}</li>)}</ul></details>}</>}
      {tab !== 'profile' && <div className="mt-5 flex justify-between items-center gap-3 border-t border-slate-200 pt-4 text-sm"><span>Página {page} de {Math.max(1, Math.ceil((tab === 'payments' ? data.paymentsTotal : data.eventsTotal) / 20))}</span><div className="flex gap-2"><Button variant="outline" size="sm" disabled={page === 1 || busy} onClick={() => setPage(p => p - 1)}>Anterior</Button><Button variant="outline" size="sm" disabled={page * 20 >= (tab === 'payments' ? data.paymentsTotal : data.eventsTotal) || busy} onClick={() => setPage(p => p + 1)}>Próxima</Button></div></div>}
    </div>}
  </section>
}
