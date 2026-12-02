import { useEffect, useState } from 'react'
import AgendaSetup, { type BookingSetup } from './AgendaSetup'
import { ArrowLeft, ArrowRight, CalendarDays, CheckCircle2, Circle, FlaskConical, Pause, Play, Save, Send, Settings2 } from 'lucide-react'
import { aiAgentsApi } from '@/lib/api'
import WorkflowConnection from '@/components/bots/WorkflowConnection'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { useToast } from '@/hooks/use-toast'

function unwrap(r: any) { if (!r.success) throw new Error(r.error?.message || 'Não foi possível concluir.'); return r.data }
const empty = { executionMode: 'n8n', n8nWebhookUrl: '', n8nSecret: '', n8nTimeoutSeconds: 60, hasN8nSecret: false, verifiedAt: null, playgroundAt: null, contractVersion: '1.0', externalKnowledge: false, eventWebhookUrl: '', eventWebhookSecret: '', eventIncludePhone: false }
const initialRules = {
  timezone: 'America/Sao_Paulo',
  periods: {
    morning: { start: '00:00', end: '12:00' },
    afternoon: { start: '12:00', end: '18:00' },
    evening: { start: '18:00', end: '23:59' },
  },
  specialists: [], services: [], holidays: [], blocks: [],
}
const steps = ['Assistente', 'Agenda', 'Automações', 'Testar e ativar']
const automationOptions = [
  ['previousDay', 'Lembrete no dia anterior'],
  ['sameDay', 'Lembrete no dia da consulta'],
  ['afterCompleted', 'Mensagem no dia seguinte à consulta concluída'],
] as const

function PreferenceSwitch({ label, checked, disabled, change }: {
  label: string; checked: boolean; disabled: boolean; change: (value: boolean) => void
}) {
  return <label className="flex min-h-11 items-center justify-between gap-4 text-sm font-medium">
    {label}
    <Switch aria-label={label} checked={checked} disabled={disabled} onCheckedChange={change} />
  </label>
}
export default function N8nSettings() {
  const { toast } = useToast()
  const [agent, setAgent] = useState<any>(null)
  const [agendaToken, setAgendaToken] = useState('')
  const [config, setConfig] = useState<any>(empty)
  const [choices, setChoices] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  const [dirty, setDirty] = useState(false)
  const [approved, setApproved] = useState(false)
  const [message, setMessage] = useState('')
  const [chat, setChat] = useState<{ role: string; content: string }[]>([])
  const [state, setState] = useState({})
  const [handoff, setHandoff] = useState(false)
  const [step, setStep] = useState<number | 'technical' | 'summary'>(0)
  const [name, setName] = useState('')
  const [operationDirty, setOperationDirty] = useState(false)
  const [booking, setBooking] = useState<BookingSetup | null>(null)
  const [bookingError, setBookingError] = useState('')
  const [bookingDirty, setBookingDirty] = useState(false)
  const [advancedRules, setAdvancedRules] = useState<string | null>(null)
  const [diagnostics, setDiagnostics] = useState<{ pending: number; failed: number } | null>(null)
  const [agendaLoading, setAgendaLoading] = useState(false)
  const [showHandoffTerms, setShowHandoffTerms] = useState(false)
  const connected = Boolean(agent && config.hasN8nSecret && config.n8nWebhookUrl)
  const pending = dirty || operationDirty || bookingDirty
  const remindersReady = Boolean(config.contractVersion === '2.0' && config.eventWebhookUrl && config.hasEventWebhookSecret)
  async function loadAgenda() {
    setBookingError('')
    setAgendaLoading(true)
    try {
      const result = unwrap(await aiAgentsApi.getBookingSetup()) as BookingSetup
      setBooking({ ...result, rules: result.rules ?? { ...initialRules, timezone: config.timezone || initialRules.timezone } })
    } catch {
      setBookingError('Não foi possível carregar a agenda. Confira se a clínica tem acesso a Agendamentos.')
    } finally { setAgendaLoading(false) }
  }
  useEffect(() => {
    if ((step === 1 || step === 'summary') && !booking && !bookingError && !agendaLoading) void loadAgenda()
  }, [step, booking, bookingError, agendaLoading])
  function editOperation(key: string, value: unknown) {
    setConfig((current: any) => ({ ...current, [key]: value }))
    setOperationDirty(true)
    resetChat()
  }
  async function saveOperation() {
    if (operationDirty && !name.trim()) throw new Error('Informe o nome da assistente.')
    if (operationDirty && config.workingDays?.length === 0) throw new Error('Escolha pelo menos um dia de atendimento na agenda.')
    if (bookingDirty && booking) {
      const rules = unwrap(await aiAgentsApi.saveBookingRules(booking.rules))
      setBooking({ ...booking, rules })
      setBookingDirty(false)
    }
    if (!agent || !operationDirty) return
    const followUp = config.appointmentFollowUp
    const saved = unwrap(await aiAgentsApi.saveOperation(agent.id, {
      name: name.trim(),
      bookingEnabled: Boolean(config.bookingEnabled),
      serviceIds: config.agendaAccess?.serviceIds,
      nativeSdrTask: Boolean(config.agendaAccess?.nativeSdrTask),
      patientRead: Boolean(config.agendaAccess?.patientRead),
      handoffTerms: (config.handoffTerms ?? []).map((term: string) => term.trim()).filter(Boolean),
      workingDays: config.workingDays,
      previousDay: followUp?.previousDay || null,
      sameDay: followUp?.sameDay || null,
      afterCompleted: followUp?.afterCompleted || null,
    }))
    setName(saved.name)
    setAgent({ ...agent, name: saved.name })
    setOperationDirty(false)
    if (!agent.isActive) setConfig((current: any) => ({ ...current, playgroundAt: null }))
    toast({ title: 'Preferências da clínica salvas' })
  }
  function resetChat() { setChat([]); setState({}); setHandoff(false); setApproved(false); setMessage('') }
  async function select(item: any, c?: any) {
    const settings = c || unwrap(await aiAgentsApi.getConfig(item.id))
    setAgendaToken('')
    setDiagnostics(null)
    setName(item.name ?? '')
    setOperationDirty(false)
    setAgent(item); setConfig({ ...empty, ...settings, executionMode: 'n8n', n8nSecret: '', removeN8nSecret: false }); setDirty(false); resetChat()
  }
  async function load() {
    setLoading(true)
    try {
      const bots = unwrap(await aiAgentsApi.list())
      const all = await Promise.all(bots.map(async (bot: any) => ({ bot, config: unwrap(await aiAgentsApi.getConfig(bot.id)) })))
      const external = all.filter(entry => entry.config?.executionMode === 'n8n')
      setChoices(external.map(entry => entry.bot))
      const preferred = external.find(entry => entry.bot.isActive) || external[0]
      if (preferred) {
        await select(preferred.bot, preferred.config)
        if (preferred.bot.isActive || preferred.config?.playgroundAt) setStep('summary')
      }
      setError('')
    } catch (e: any) { setError(e.message) } finally { setLoading(false) }
  }
  useEffect(() => { void load() }, [])
  const act = async (fn: () => Promise<void>) => { setBusy(true); setActionError(''); try { await fn() } catch (e: any) { setActionError(e.message); toast({ title: 'Não foi possível concluir', description: e.message, variant: 'destructive' }) } finally { setBusy(false) } }
  const change = (key: string, value: any) => { setConfig((c: any) => ({ ...c, [key]: value })); setDirty(true); resetChat() }
  async function save() {
    let current = agent
    if (!current) {
      current = unwrap(await aiAgentsApi.create({ name: name.trim() || 'Assistente da clínica', basePrompt: 'Siga as regras do workflow da clínica e encaminhe à equipe quando necessário.' }))
      setAgent(current)
    }
    unwrap(await aiAgentsApi.saveConfig(current.id, {
      ...config,
      executionMode: 'n8n',
      ...((config.contractVersion !== '2.0' || !config.eventWebhookUrl) ? { appointmentFollowUp: null } : {}),
      ...(!agent ? { bookingEnabled: false, agendaAccess: { serviceIds: [] } } : {}),
    }))
    await select({ ...current, isActive: false })
    setStep(0)
    toast({ title: 'Conexão salva', description: 'Agora você pode configurar a agenda e testar o atendimento.' })
  }
  const testBlocked = pending ? 'Salve as alterações antes de testar.' : !connected ? 'A equipe responsável precisa conectar a assistente antes do teste.' : handoff ? 'Reinicie o teste para iniciar outra conversa.' : ''
  const activationBlocked = !connected ? 'Aguardando a conexão da assistente.' : pending ? 'Salve as alterações e teste novamente.' : !config.playgroundAt ? 'Envie uma mensagem no teste de conversa e aguarde uma resposta válida antes de ativar.' : !config.verifiedAt ? 'Valide a conexão antes de ativar.' : !approved ? 'Confirme a aprovação abaixo para ativar.' : ''
  async function testConversation() {
    if (busy || testBlocked || !message.trim()) return
    await act(async () => {
      const text = message.trim()
      if (!config.verifiedAt) {
        unwrap(await aiAgentsApi.testKey(agent.id))
        setConfig((c: any) => ({ ...c, verifiedAt: new Date().toISOString() }))
      }
      const result = unwrap(await aiAgentsApi.playground(agent.id, text, chat, state))
      setChat([...chat, { role: 'user', content: text }, ...(result.messages?.length ? result.messages : [result.reply]).map((content: string) => ({ role: 'assistant' as const, content }))])
      setState(result.state || {}); setHandoff(Boolean(result.handoff)); setMessage('')
      setConfig((c: any) => ({ ...c, playgroundAt: new Date().toISOString() }))
    })
  }
  function toggleBooking(enabled: boolean) {
    if (enabled && !config.bookingEnabled && !config.agendaAccess?.serviceIds) {
      editOperation('agendaAccess', { ...config.agendaAccess, serviceIds: [] })
    }
    editOperation('bookingEnabled', enabled)
  }
  const selectedServices = booking?.services.filter(item => config.agendaAccess?.serviceIds?.includes(item.id) ?? true)
  const activeAutomations = [...automationOptions.filter(([key]) => config.appointmentFollowUp?.[key]).map(([, label]) => label),
    ...(config.agendaAccess?.nativeSdrTask ? ['Tarefa para a equipe'] : [])]
  async function issueAgendaToken() {
    if (config.hasAgendaToken && !window.confirm('Gerar outro token invalida o token de agenda atual. Continuar?')) return
    await act(async () => {
      const result = unwrap(await aiAgentsApi.issueAgendaToken(agent.id))
      setAgendaToken(result.token)
      setConfig((current: any) => ({ ...current, hasAgendaToken: true }))
    })
  }
  async function revokeAgendaToken() {
    if (!window.confirm('Revogar o acesso do workflow à consulta de agenda?')) return
    await act(async () => {
      unwrap(await aiAgentsApi.revokeAgendaToken(agent.id))
      setAgendaToken('')
      setConfig((current: any) => ({ ...current, hasAgendaToken: false }))
    })
  }
  return <div className="mx-auto max-w-4xl space-y-5">
    {loading ? <p role="status">Carregando conexão…</p> : error ? <div role="alert" className="space-y-3 rounded-xl border border-destructive/30 p-4"><p>{error}</p><Button variant="outline" onClick={() => void load()}>Tentar novamente</Button></div> : <>
      {choices.length > 1 && <label className="grid gap-2 text-sm">Conexão existente<select disabled={busy} className="rounded-lg border bg-background p-3" value={agent?.id || ''} onChange={e => { if (!pending || window.confirm('Descartar alterações não salvas?')) void act(() => select(choices.find(c => c.id === Number(e.target.value)))) }}>{choices.map(c => <option key={c.id} value={c.id}>{c.name}{c.isActive ? ' · Ativo' : ''}</option>)}</select></label>}
      {actionError && <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">{actionError}</div>}
      {typeof step === 'number' && <nav aria-label="Configuração do atendimento" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {steps.map((label, index) => <Button key={label} type="button" variant={step === index ? 'default' : 'outline'}
          className="min-h-11 justify-start whitespace-normal" aria-current={step === index ? 'step' : undefined}
          disabled={busy} onClick={() => { setAgendaToken(''); setStep(index) }}>{index + 1}. {label}</Button>)}
      </nav>}
      {step === 0 && <section className="space-y-4 rounded-xl border bg-card p-5">
        <h3 className="text-lg font-semibold">Sua assistente no WhatsApp</h3>
        <div className="rounded-lg border bg-muted/30 p-4 text-sm">
          <p className="font-medium">{config.verifiedAt ? 'Conexão validada' : connected ? 'Conexão pronta para testar' : 'Aguardando conexão'}</p>
          <p className="mt-1 text-muted-foreground">{connected ? 'Escolha o que a assistente pode fazer pela clínica.' : 'A pessoa responsável pela integração precisa preparar o acesso. Enquanto isso, você pode conferir os serviços e horários da clínica.'}</p>
          {!connected && <Button variant="outline" className="mt-3 min-h-11" disabled={busy} onClick={() => setStep('technical')}>Preparar conexão</Button>}
        </div>
        <label className="grid gap-2 text-sm font-medium">Nome da assistente
          <Input className="min-h-11" value={name} maxLength={120} disabled={busy || dirty} onChange={e => { setName(e.target.value); if (agent) setOperationDirty(true) }} placeholder="Ex.: Assistente da Clínica" />
        </label>
        <div className="flex flex-wrap gap-2 text-sm"><span className="rounded-full bg-muted px-3 py-1">Atendimento pelo WhatsApp</span>{config.bookingEnabled && <span className="rounded-full bg-muted px-3 py-1">Agendamento automático</span>}</div>
      </section>}
      {step === 'summary' && <section className="space-y-4 rounded-xl border bg-card p-5">
        <h3 className="text-lg font-semibold">{agent?.name || 'Assistente da clínica'}</h3>
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div><dt className="text-muted-foreground">Atendimento</dt><dd>{agent?.isActive ? 'Ativo' : 'Pausado'}</dd></div>
          <div><dt className="text-muted-foreground">Conexão</dt><dd>{config.verifiedAt ? 'Validada' : 'Aguardando validação'}</dd></div>
          <div><dt className="text-muted-foreground">Agendamento automático</dt><dd>{config.bookingEnabled ? selectedServices ? selectedServices.map(service => service.name).join(', ') || 'Nenhum serviço selecionado' : 'Consulte os serviços na agenda' : 'Desligado'}</dd></div>
          <div><dt className="text-muted-foreground">Automações</dt><dd>{activeAutomations.join(', ') || 'Desligadas'}</dd></div>
          <div><dt className="text-muted-foreground">Última validação</dt><dd>{config.verifiedAt ? new Date(config.verifiedAt).toLocaleString('pt-BR') : 'Aguardando'}</dd></div>
        </dl>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {['Editar assistente', 'Editar agenda', 'Editar automações'].map((label, index) => <Button key={label} variant="outline" className="min-h-11 justify-between" disabled={busy} onClick={() => setStep(index)}>{label}<ArrowRight className="size-4" /></Button>)}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setStep(3)} className="min-h-11">{agent?.isActive ? 'Testar atendimento' : 'Testar e reativar'}</Button>
          {agent?.isActive && <Button variant="outline" className="min-h-11" disabled={busy} onClick={() => void act(async () => {
            setAgent(unwrap(await aiAgentsApi.update(agent.id, { isActive: false })))
            toast({ title: 'Atendimento pausado' })
          })}><Pause className="mr-2 size-4" />Pausar atendimento</Button>}
        </div>
      </section>}
      {step === 'technical' && <div className="space-y-4">
      <h3 className="text-lg font-semibold">Conexão técnica</h3>
      <WorkflowConnection config={config} dirty={dirty} busy={busy} n8nOnly change={change} test={() => void act(async () => { unwrap(await aiAgentsApi.testKey(agent.id)); setConfig((c: any) => ({ ...c, verifiedAt: new Date().toISOString() })); toast({ title: 'Workflow validado' }) })} />
      <section className="space-y-4 rounded-xl border bg-card p-5">
        <label className="grid gap-2 text-sm">Versão do contrato
          <select className="w-fit rounded-md border bg-background p-2" value={config.contractVersion} disabled={busy} onChange={e => change('contractVersion', e.target.value)}>
            <option value="1.0">1.0</option><option value="2.0">2.0</option>
          </select>
        </label>
        {config.contractVersion === '2.0' && <>
          <label className="flex gap-2 text-sm"><input type="checkbox" disabled={busy} checked={config.externalKnowledge} onChange={e => change('externalKnowledge', e.target.checked)} />Aceitar referências do RAG externo deste agente</label>
          <label className="grid gap-2 text-sm">URL do webhook de eventos de agenda
            <Input type="url" value={config.eventWebhookUrl} disabled={busy} onChange={e => change('eventWebhookUrl', e.target.value)} />
          </label>
          {config.eventWebhookUrl && <>
            <label className="grid gap-2 text-sm">Token do webhook de confirmação
              <Input type="password" autoComplete="new-password" value={config.eventWebhookSecret} disabled={busy} placeholder={config.hasEventWebhookSecret ? 'Token salvo com segurança' : ''} onChange={e => change('eventWebhookSecret', e.target.value)} />
            </label>
            <label className="flex gap-2 text-sm"><input type="checkbox" checked={config.eventIncludePhone} disabled={busy} onChange={e => change('eventIncludePhone', e.target.checked)} />Incluir telefone na confirmação para contato da SDR</label>
            <div className="grid gap-3">
              <label className="grid gap-1 text-sm sm:col-span-3">Mensagem aprovada para falha do workflow
                <Input maxLength={1000} value={config.appointmentFollowUp?.fallbackReply || ''} disabled={busy} onChange={e => change('appointmentFollowUp', { ...config.appointmentFollowUp, fallbackReply: e.target.value || undefined })} />
              </label>
              <label className="grid gap-1 text-sm sm:col-span-3">ID do template aprovado de lembrete da Meta
                <Input type="number" min="1" value={config.appointmentFollowUp?.reminderTemplateId || ''} disabled={busy} onChange={e => change('appointmentFollowUp', { ...config.appointmentFollowUp, reminderTemplateId: e.target.value ? Number(e.target.value) : undefined })} />
              </label>
            </div>
          </>}
        </>}
      </section>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-4"><p className="text-sm text-muted-foreground">{dirty ? 'Alterações não salvas. Salvar desativa este atendimento até você validá-lo novamente.' : 'O token salvo não volta a ser exibido.'}</p><Button disabled={busy || !config.n8nWebhookUrl || (!config.hasN8nSecret && !config.n8nSecret) || (!dirty && Boolean(agent))} onClick={() => void act(save)}><Save className="mr-2 h-4 w-4" />Salvar conexão</Button></div>
      {agent && config.hasN8nSecret && <section className="space-y-3 rounded-xl border bg-card p-5">
        <h3 className="font-semibold">Consulta de agenda pelo n8n</h3>
        <p className="text-sm text-muted-foreground">Use este token na credencial HTTP do n8n para consultar os horários livres desta clínica.</p>
        <code className="block break-all text-sm">GET /api/agentes-ia/agenda/disponibilidade</code>
        {agendaToken && <label className="grid gap-2 text-sm">Token de agenda (exibido uma vez)
          <Input readOnly value={agendaToken} onFocus={event => event.currentTarget.select()} autoComplete="off" />
        </label>}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy || dirty} onClick={() => void issueAgendaToken()}>{config.hasAgendaToken ? 'Gerar novo token' : 'Gerar token de agenda'}</Button>
          {config.hasAgendaToken && <Button variant="outline" disabled={busy || dirty} onClick={() => void revokeAgendaToken()}>Revogar token de agenda</Button>}
        </div>
      </section>}
      {agent && <section className="space-y-3 rounded-xl border bg-card p-5">
        <h3 className="font-semibold">Diagnóstico de eventos de agenda</h3>
        <Button variant="outline" disabled={busy} onClick={() => void act(async () => setDiagnostics(unwrap(await aiAgentsApi.getAgendaDiagnostics(agent.id))))}>Consultar entregas</Button>
        {diagnostics && <p role="status" className="text-sm">{diagnostics.pending} pendentes · {diagnostics.failed} com falha</p>}
      </section>}
      <details className="space-y-3 rounded-xl border bg-card p-5">
        <summary className="cursor-pointer font-semibold">Feriados, bloqueios e regras avançadas de agenda</summary>
        <p className="text-sm text-muted-foreground">Use o editor abaixo para administrar as regras da clínica que não aparecem na escala semanal.</p>
        {advancedRules === null ? <Button variant="outline" disabled={busy || dirty} onClick={() => void act(async () => {
          setAdvancedRules(JSON.stringify(unwrap(await aiAgentsApi.getBookingRules()) ?? initialRules, null, 2))
        })}>Abrir editor avançado</Button> : <>
          <label className="grid gap-2 text-sm">Regras da agenda em JSON
            <textarea className="min-h-64 rounded-md border bg-background p-3 font-mono" value={advancedRules} disabled={busy} spellCheck={false} onChange={e => setAdvancedRules(e.target.value)} />
          </label>
          <Button disabled={busy || dirty} onClick={() => void act(async () => {
            let rules: unknown
            try { rules = JSON.parse(advancedRules) } catch { throw new Error('Confira o formato JSON das regras de agenda.') }
            const saved = unwrap(await aiAgentsApi.saveBookingRules(rules))
            setAdvancedRules(JSON.stringify(saved, null, 2))
            setBooking(null)
            resetChat()
            toast({ title: 'Regras da agenda salvas' })
          })}>Salvar regras avançadas</Button>
        </>}
      </details>
      </div>}
      {step === 1 && <section className="space-y-4 rounded-xl border bg-card p-5">
        <h3 className="flex items-center gap-2 text-lg font-semibold"><CalendarDays className="size-5 text-primary" />Serviços e horários</h3>
        {agent && <PreferenceSwitch label="Permitir que a assistente ofereça horários" checked={Boolean(config.bookingEnabled)} change={toggleBooking} disabled={busy || dirty} />}
        {bookingError ? <div role="alert" className="space-y-2 text-sm"><p>{bookingError}</p><Button onClick={() => void loadAgenda()} variant="outline">Tentar novamente</Button></div> :
          booking ? <>{agent && !config.agendaAccess?.serviceIds && <p className="text-sm text-muted-foreground">A configuração anterior permite todo o catálogo ativo. Altere a seleção para escolher serviços específicos.</p>}<AgendaSetup setup={booking} disabled={busy || dirty} canSelect={Boolean(agent)}
            selected={config.agendaAccess?.serviceIds ?? booking.services.map(service => service.id)}
            needsRules={config.contractVersion === '2.0' || booking.rules.services.length > 0}
            workingDays={config.workingDays ?? [1, 2, 3, 4, 5]}
            changeWorkingDays={agent ? days => editOperation('workingDays', days) : undefined}
            changeSelected={ids => editOperation('agendaAccess', { ...config.agendaAccess, serviceIds: ids })}
            changeRules={rules => { setBooking({ ...booking, rules }); setBookingDirty(true); resetChat() }} /></> :
          <p role="status" className="text-sm text-muted-foreground">Carregando serviços e profissionais…</p>}
      </section>}
      {step === 2 && <section className="space-y-4 rounded-xl border bg-card p-5">
        <h3 className="text-lg font-semibold">O que acontece depois do agendamento</h3>
        {!agent && <p className="text-sm text-muted-foreground">Conecte a assistente para editar as automações.</p>}
        {agent && <>
          {config.contractVersion === '2.0' && <>
            <PreferenceSwitch label="Criar uma tarefa para a equipe após confirmar o agendamento" checked={Boolean(config.agendaAccess?.nativeSdrTask)} disabled={busy || dirty} change={checked => editOperation('agendaAccess', { ...config.agendaAccess, nativeSdrTask: checked })} />
            <PreferenceSwitch label="Permitir consultar os agendamentos da pessoa que está conversando" checked={Boolean(config.agendaAccess?.patientRead)} disabled={busy || dirty} change={checked => editOperation('agendaAccess', { ...config.agendaAccess, patientRead: checked })} />
          </>}
          {remindersReady ?
            automationOptions.map(([key, label]) => <div key={key} className="grid gap-2 rounded-lg border p-3 sm:grid-cols-[1fr_auto]">
              <PreferenceSwitch label={label} checked={Boolean(config.appointmentFollowUp?.[key])} disabled={busy || dirty} change={checked => editOperation('appointmentFollowUp', { ...config.appointmentFollowUp, [key]: checked ? '09:00' : null })} />
              {config.appointmentFollowUp?.[key] && <Input aria-label={`Horário — ${label}`} className="min-h-11" type="time" value={config.appointmentFollowUp[key]} disabled={busy || dirty} onChange={e => editOperation('appointmentFollowUp', { ...config.appointmentFollowUp, [key]: e.target.value || null })} />}
            </div>) : <p className="text-sm text-muted-foreground">A equipe técnica precisa preparar a conexão de lembretes para liberar os horários de envio.</p>}
          <div className="space-y-2 rounded-lg border p-4">
          <p className="text-sm font-medium">Encaminhar para minha equipe</p>
          <p className="text-sm text-muted-foreground">Pedidos para falar com uma pessoa são encaminhados automaticamente. Você pode adicionar outras frases que devem chamar a equipe.</p>
          <Button variant="outline" className="min-h-11" aria-expanded={showHandoffTerms} onClick={() => setShowHandoffTerms(!showHandoffTerms)}>{showHandoffTerms ? 'Fechar frases adicionais' : 'Editar frases adicionais'}</Button>
          {showHandoffTerms && <label className="grid gap-2 text-sm font-medium">Frases adicionais
            <textarea className="min-h-24 rounded-md border bg-background p-3" value={(config.handoffTerms ?? []).join('\n')} disabled={busy || dirty} placeholder="Uma frase por linha, como: quero falar com uma pessoa" onChange={e => editOperation('handoffTerms', e.target.value.split('\n'))} />
          </label>}
          </div>
        </>}
      </section>}
      {step === 3 && <>
      <section className="space-y-4 rounded-xl border bg-card p-5"><h3 className="flex items-center gap-2 font-semibold"><FlaskConical className="h-4 w-4" />Simulador de atendimento</h3><p className="text-sm text-muted-foreground">Experimente uma conversa com dados fictícios. O SellClin simula o agendamento sem reservar horários ou enviar mensagens pelo WhatsApp. A integração também precisa respeitar o modo de teste.</p>
        <div className="flex flex-wrap gap-2" aria-label="Sugestões de mensagem">{['Olá, como funciona o atendimento?', 'Quero marcar uma consulta', 'Quero falar com a equipe'].map(example => <Button key={example} type="button" className="min-h-11 whitespace-normal" variant="outline" disabled={busy || Boolean(testBlocked)} onClick={() => setMessage(example)}>{example}</Button>)}</div>
        <div aria-live="polite" className="max-h-80 min-h-24 space-y-3 overflow-auto rounded-lg bg-muted/30 p-3">{chat.length === 0 && <p className="text-sm text-muted-foreground">Envie uma mensagem para conferir o retorno do workflow.</p>}{chat.map((m, i) => <p key={i} className={`whitespace-pre-wrap rounded-lg border p-3 text-sm ${m.role === 'user' ? 'ml-8 bg-primary/5' : 'mr-8 bg-background'}`}><strong>{m.role === 'user' ? 'Você' : 'Assistente'}: </strong>{m.content}</p>)}</div>
        {handoff && <p className="text-sm text-amber-700">O workflow transferiu esta conversa à equipe. Reinicie para testar novamente.</p>}
        {testBlocked && <p role="status" className="text-sm text-amber-700">{testBlocked}</p>}<form className="flex gap-2" onSubmit={e => { e.preventDefault(); void testConversation() }}><Input aria-label="Mensagem de teste" value={message} onChange={e => setMessage(e.target.value)} maxLength={4000} className="min-h-11" placeholder="Digite uma mensagem de teste" /><Button className="min-h-11 min-w-11" type="submit" disabled={busy || Boolean(testBlocked) || !message.trim()}><Send className="h-4 w-4" /><span className="sr-only">Enviar teste</span></Button></form><Button variant="ghost" onClick={resetChat}>Reiniciar teste</Button>
      </section>
      <section className="space-y-4 rounded-xl border bg-card p-5">
        <h3 className="font-semibold">Atendimento no WhatsApp</h3>
        <p className="text-sm text-muted-foreground">Ao ativar, esta assistente assume as conversas automáticas da clínica. Conversas que já estão com a equipe continuam com atendimento humano.</p>
        <ul className="grid gap-2 rounded-lg border bg-muted/30 p-4 text-sm" aria-label="Requisitos para ativar">
          {([
            [connected, 'Conectar a assistente'],
            [Boolean(config.verifiedAt) && !dirty, 'Validar a conexão'],
            [Boolean(config.playgroundAt) && !pending, 'Testar uma conversa'],
          ] as const).map(([done, label]) => <li className="flex items-center gap-2" key={label}>
            {done ? <CheckCircle2 className="size-4 text-emerald-700 dark:text-emerald-400" /> : <Circle className="size-4 text-muted-foreground" />}
            <span className="sr-only">{done ? 'Concluído' : 'Pendente'}</span>{label}
          </li>)}
        </ul>
        {agent?.isActive ? <Button variant="outline" disabled={busy} onClick={() => void act(async () => {
          setAgent(unwrap(await aiAgentsApi.update(agent.id, { isActive: false })))
          setStep('summary')
        })}><Pause className="mr-2 h-4 w-4" />Pausar atendimento</Button> : <>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" className="mt-0.5 size-4 accent-primary" checked={approved} disabled={busy} onChange={e => setApproved(e.target.checked)} />
            Revisei o teste e aprovo o compartilhamento dos dados da clínica com a integração e os custos envolvidos.
          </label>
          {activationBlocked && <p id="activation-blocked" role="status" className="text-sm text-muted-foreground">{activationBlocked}</p>}
          <Button className="min-h-11" disabled={busy || Boolean(activationBlocked)} aria-describedby={activationBlocked ? 'activation-blocked' : undefined} onClick={() => void act(async () => {
            setAgent(unwrap(await aiAgentsApi.activate(agent.id)))
            setStep('summary')
            toast({ title: 'Assistente ativada' })
          })}><Play className="mr-2 h-4 w-4" />Ativar assistente</Button>
        </>}
      </section>
      </>}
      <footer className="sticky bottom-0 z-10 flex flex-wrap items-center gap-2 rounded-xl border bg-card p-3 shadow-sm">
        {step !== 'technical' && <Button variant="ghost" className="min-h-11" disabled={busy || operationDirty || bookingDirty} onClick={() => setStep('technical')}><Settings2 className="mr-2 size-4" />Configurações técnicas</Button>}
        {agent && step !== 'summary' && <Button variant="ghost" className="min-h-11" disabled={busy} onClick={() => { setAgendaToken(''); setStep('summary') }}>Visão geral</Button>}
        {step === 'technical' && <Button variant="outline" className="min-h-11" disabled={busy} onClick={() => { setAgendaToken(''); setStep(0) }}>Voltar à configuração</Button>}
        <div className="ml-auto flex flex-wrap gap-2">
          {typeof step === 'number' && step > 0 && <Button variant="ghost" className="min-h-11" disabled={busy} onClick={() => setStep(step - 1)}><ArrowLeft className="mr-2 size-4" />Voltar</Button>}
          {step !== 'technical' && (operationDirty || bookingDirty) && <Button variant="outline" className="min-h-11" disabled={busy || dirty} onClick={() => void act(saveOperation)}>Salvar preferências</Button>}
          {typeof step === 'number' && step < 3 && <Button className="min-h-11" disabled={busy || dirty} onClick={() => void act(async () => { if (operationDirty || bookingDirty) await saveOperation(); setStep(step + 1) })}>Continuar</Button>}
        </div>
      </footer>
    </>}
  </div>
}
