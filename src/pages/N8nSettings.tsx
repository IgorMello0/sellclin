import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft, CalendarDays, FlaskConical, Pause, Play, Save, Send, Settings2 } from 'lucide-react'
import { aiAgentsApi } from '@/lib/api'
import WorkflowConnection from '@/components/bots/WorkflowConnection'
import { Button, buttonVariants } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { useToast } from '@/hooks/use-toast'

function unwrap(r: any) { if (!r.success) throw new Error(r.error?.message || 'Não foi possível concluir.'); return r.data }
const empty = { executionMode: 'n8n', n8nWebhookUrl: '', n8nSecret: '', n8nTimeoutSeconds: 60, hasN8nSecret: false, verifiedAt: null, playgroundAt: null, contractVersion: '1.0', externalKnowledge: false, eventWebhookUrl: '', eventWebhookSecret: '', eventIncludePhone: false }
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
  const [message, setMessage] = useState('')
  const [chat, setChat] = useState<{ role: string; content: string }[]>([])
  const [state, setState] = useState({})
  const [handoff, setHandoff] = useState(false)
  const [panel, setPanel] = useState<'overview' | 'technical' | 'preferences'>('overview')
  const [name, setName] = useState('')
  const [operationDirty, setOperationDirty] = useState(false)
  const [services, setServices] = useState<{ id: number; name: string }[] | null>(null)
  const [diagnostics, setDiagnostics] = useState<{ pending: number; failed: number } | null>(null)
  const [showHandoffTerms, setShowHandoffTerms] = useState(false)
  const connected = Boolean(agent && config.hasN8nSecret && config.n8nWebhookUrl)
  const pending = dirty || operationDirty
  const remindersReady = Boolean(config.contractVersion === '2.0' && config.eventWebhookUrl && config.hasEventWebhookSecret)
  function editOperation(key: string, value: unknown) {
    setConfig((current: any) => ({ ...current, [key]: value }))
    setOperationDirty(true)
    resetChat()
  }
  async function saveOperation() {
    if (operationDirty && !name.trim()) throw new Error('Informe o nome da assistente.')
    if (operationDirty && config.workingDays?.length === 0) throw new Error('Escolha pelo menos um dia de atendimento na agenda.')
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
  function resetChat() { setChat([]); setState({}); setHandoff(false); setMessage('') }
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
      if (preferred) await select(preferred.bot, preferred.config)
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
      ...(!agent ? { bookingEnabled: false } : {}),
    }))
    await select({ ...current, isActive: false })
    setPanel('overview')
    toast({ title: 'Conexão salva' })
  }
  const testBlocked = pending ? 'Salve as alterações antes de testar.' : !connected ? 'A equipe responsável precisa conectar a assistente antes do teste.' : handoff ? 'Reinicie o teste para iniciar outra conversa.' : ''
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
      {panel === 'overview' && <>
        <section className="space-y-4 rounded-xl border bg-card p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <h3 className="text-lg font-semibold">{agent?.name || 'Assistente da clínica'}</h3>
            <span className={agent?.isActive ? 'rounded-full bg-emerald-100 px-3 py-1 text-sm font-medium text-emerald-900' : 'rounded-full bg-muted px-3 py-1 text-sm font-medium text-muted-foreground'}>
              {agent?.isActive ? 'Ativa' : connected ? 'Pausada' : 'Aguardando configuração'}
            </span>
          </div>
          <p className="text-sm text-muted-foreground">
            {agent?.isActive ? 'A assistente responde às conversas automáticas no WhatsApp.' :
              connected ? 'As conversas que já estão com a equipe continuam com atendimento humano.' :
                'A equipe responsável pela integração precisa conectar sua assistente.'}
          </p>
          {agent?.isActive ? <Button variant="outline" className="min-h-11" disabled={busy} onClick={() => void act(async () => {
            setAgent(unwrap(await aiAgentsApi.update(agent.id, { isActive: false })))
            toast({ title: 'Atendimento pausado' })
          })}><Pause className="mr-2 size-4" />{busy ? 'Pausando…' : 'Pausar assistente'}</Button> : connected && <>
            <Button className="min-h-11" disabled={busy} aria-describedby="assistant-activation-terms" onClick={() => void act(async () => {
              setAgent(unwrap(await aiAgentsApi.activate(agent.id, true)))
              toast({ title: 'Assistente ativada' })
            })}><Play className="mr-2 size-4" />{busy ? 'Ativando…' : 'Ativar assistente'}</Button>
            <p id="assistant-activation-terms" className="text-xs text-muted-foreground">Ao ativar, você autoriza o compartilhamento dos dados do atendimento com a integração e os custos de uso.</p>
          </>}
        </section>
        {agent && <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-5">
          <div>
            <h3 className="font-semibold">Agendamento automático</h3>
            <p className="mt-1 text-sm text-muted-foreground">{config.bookingEnabled ? 'Usa os horários disponíveis na Agenda.' : 'Desligado. Você pode ativar nas preferências.'}</p>
          </div>
          <Link className={buttonVariants({ variant: 'outline' })} to="/agenda"><CalendarDays />Abrir agenda</Link>
        </section>}
        <div className="flex flex-wrap gap-2">
          {agent && <Button variant="ghost" disabled={busy} onClick={() => setPanel('preferences')}>Preferências</Button>}
          <Button variant="ghost" disabled={busy} onClick={() => setPanel('technical')}><Settings2 className="mr-2 size-4" />Configurações técnicas</Button>
        </div>
      </>}
      {panel !== 'overview' && <Button variant="ghost" disabled={busy} onClick={() => {
        if (pending && !window.confirm('Descartar alterações não salvas?')) return
        if (pending && agent) { void act(async () => { await select(agent); setPanel('overview') }); return }
        if (pending) { setConfig(empty); setDirty(false) }
        setAgendaToken('')
        setPanel('overview')
      }}><ArrowLeft className="mr-2 size-4" />Voltar ao atendimento</Button>}
      {panel === 'technical' && <div className="space-y-4">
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
      <details className="rounded-xl border bg-card p-5">
        <summary className="cursor-pointer font-semibold">Diagnóstico de conversa</summary>
      <section className="space-y-4 rounded-xl border bg-card p-5"><h3 className="flex items-center gap-2 font-semibold"><FlaskConical className="h-4 w-4" />Simulador de atendimento</h3><p className="text-sm text-muted-foreground">Experimente uma conversa com dados fictícios. O SellClin simula o agendamento sem reservar horários ou enviar mensagens pelo WhatsApp. A integração também precisa respeitar o modo de teste.</p>
        <div className="flex flex-wrap gap-2" aria-label="Sugestões de mensagem">{['Olá, como funciona o atendimento?', 'Quero marcar uma consulta', 'Quero falar com a equipe'].map(example => <Button key={example} type="button" className="min-h-11 whitespace-normal" variant="outline" disabled={busy || Boolean(testBlocked)} onClick={() => setMessage(example)}>{example}</Button>)}</div>
        <div aria-live="polite" className="max-h-80 min-h-24 space-y-3 overflow-auto rounded-lg bg-muted/30 p-3">{chat.length === 0 && <p className="text-sm text-muted-foreground">Envie uma mensagem para conferir o retorno do workflow.</p>}{chat.map((m, i) => <p key={i} className={`whitespace-pre-wrap rounded-lg border p-3 text-sm ${m.role === 'user' ? 'ml-8 bg-primary/5' : 'mr-8 bg-background'}`}><strong>{m.role === 'user' ? 'Você' : 'Assistente'}: </strong>{m.content}</p>)}</div>
        {handoff && <p className="text-sm text-amber-700">O workflow transferiu esta conversa à equipe. Reinicie para testar novamente.</p>}
        {testBlocked && <p role="status" className="text-sm text-amber-700">{testBlocked}</p>}<form className="flex gap-2" onSubmit={e => { e.preventDefault(); void testConversation() }}><Input aria-label="Mensagem de teste" value={message} onChange={e => setMessage(e.target.value)} maxLength={4000} className="min-h-11" placeholder="Digite uma mensagem de teste" /><Button className="min-h-11 min-w-11" type="submit" disabled={busy || Boolean(testBlocked) || !message.trim()}><Send className="h-4 w-4" /><span className="sr-only">Enviar teste</span></Button></form><Button variant="ghost" onClick={resetChat}>Reiniciar teste</Button>
      </section>
      </details>
      </div>}
      {panel === 'preferences' && <section className="space-y-4 rounded-xl border bg-card p-5">
        <h3 className="text-lg font-semibold">Preferências</h3>
        <label className="grid gap-2 text-sm font-medium">Nome da assistente
          <Input value={name} maxLength={120} disabled={busy} onChange={e => { setName(e.target.value); setOperationDirty(true) }} />
        </label>
        <PreferenceSwitch label="Permitir que a assistente ofereça horários" checked={Boolean(config.bookingEnabled)}
          disabled={busy} change={enabled => editOperation('bookingEnabled', enabled)} />
        {config.bookingEnabled && <details className="rounded-lg border p-3">
          <summary className="cursor-pointer text-sm font-medium">Serviços que a assistente pode agendar</summary>
          <p className="my-2 text-sm text-muted-foreground">A disponibilidade de cada serviço vem da Agenda.</p>
          {!services ? <Button variant="outline" disabled={busy} onClick={() => void act(async () => {
            setServices(unwrap(await aiAgentsApi.getBookingSetup()).services)
          })}>Ver serviços</Button> : services.length ? services.map(service => {
            const selected: number[] = config.agendaAccess?.serviceIds ?? services.map(item => item.id)
            return <label key={service.id} className="flex min-h-10 items-center gap-2 text-sm">
              <input type="checkbox" checked={selected.includes(service.id)} disabled={busy} onChange={e =>
                editOperation('agendaAccess', { ...config.agendaAccess, serviceIds: e.target.checked ? [...selected, service.id] : selected.filter(id => id !== service.id) })} />
              {service.name}
            </label>
          }) : <p className="text-sm text-muted-foreground">Nenhum serviço ativo.</p>}
        </details>}
        <h4 className="pt-2 font-semibold">Depois do agendamento</h4>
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
        <Button disabled={busy || !operationDirty} onClick={() => void act(saveOperation)}>Salvar preferências</Button>
      </section>}
    </>}
  </div>
}
