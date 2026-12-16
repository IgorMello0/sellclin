import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft, CalendarDays, FlaskConical, Pause, Play, Check, Send, Bot, SlidersHorizontal, Plug, Users, Activity } from 'lucide-react'
import { aiAgentsApi } from '@/lib/api'
import { ActionBar, ActionRow, ConfirmAction, Disclosure, PanelState, StatusPill, ToggleRow } from '@/components/ui/workspace'
import { Button } from '@/components/ui/button'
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
  const [panel, setPanel] = useState<'overview' | 'technical' | 'preferences' | 'handoff'>('overview')
  const [name, setName] = useState('')
  const [operationDirty, setOperationDirty] = useState(false)
  const [services, setServices] = useState<{ id: number; name: string }[] | null>(null)
  const [diagnostics, setDiagnostics] = useState<{ pending: number; failed: number } | null>(null)
  const [confirmSave,setConfirmSave] = useState(false)
  const [editingSecret,setEditingSecret] = useState(false)
  const [savedUrl,setSavedUrl] = useState('')
  const connected = Boolean(agent && config.hasN8nSecret && config.n8nWebhookUrl)
  const pending = dirty || operationDirty
  const remindersReady = Boolean(config.contractVersion === '2.0' && config.eventWebhookUrl && config.hasEventWebhookSecret)
  function editOperation(key: string, value: unknown) {
    setConfig((current: any) => ({ ...current, [key]: value }))
    setOperationDirty(true)
    resetChat()
  }
  async function saveOperation(toggle?:boolean) {
    if (toggle === undefined && !operationDirty) return
    if (!name.trim()) throw new Error('Informe o nome da assistente.')
    if ((toggle ?? config.bookingEnabled) && config.workingDays?.length === 0) throw new Error('Escolha pelo menos um dia de atendimento na agenda.')
    if (!agent) return
    let serviceIds = config.agendaAccess?.serviceIds
    if (toggle && serviceIds == null) {
      const setup = unwrap(await aiAgentsApi.getBookingSetup())
      serviceIds = setup.services.map((s:{id:number}) => s.id)
    }
    if (toggle && !serviceIds?.length) throw new Error('Selecione um serviço nas preferências para ativar o agendamento.')
    const followUp = config.appointmentFollowUp
    const saved = unwrap(await aiAgentsApi.saveOperation(agent.id, {
      name: name.trim(),
      bookingEnabled: toggle ?? Boolean(config.bookingEnabled),
      serviceIds,
      nativeSdrTask: Boolean(config.agendaAccess?.nativeSdrTask),
      patientRead: Boolean(config.agendaAccess?.patientRead),
      handoffTerms: (config.handoffTerms ?? []).map((term: string) => term.trim()).filter(Boolean),
      workingDays: config.workingDays?.length ? config.workingDays : undefined,
      previousDay: followUp?.previousDay || null,
      sameDay: followUp?.sameDay || null,
      afterCompleted: followUp?.afterCompleted || null,
    }))
    if (toggle) setConfig((c:any) => ({...c,agendaAccess:{...c.agendaAccess,serviceIds}}))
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
    setActionError('')
    setDiagnostics(null)
    setSavedUrl(settings.n8nWebhookUrl || '')
    setEditingSecret(false)
    setServices(null)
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
    if (!config.removeN8nSecret && (config.n8nTimeoutSeconds < 5 || config.n8nTimeoutSeconds > 120)) throw new Error('Em Configurações avançadas, escolha um limite entre 5 e 120 segundos.')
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
    if (!config.removeN8nSecret) {
      try { await verify(current.id) }
      catch (e:any) {
        setConfig((c:any) => ({...c,verifiedAt:null}))
        throw new Error('Configuração salva. ' + e.message + ' Confira os dados ou tente outra vez em Testes e diagnóstico.')
      }
    }
    setPanel('overview')
    toast({ title: config.removeN8nSecret ? 'Token removido' : 'Conexão verificada' })
  }
  async function verify(id:number) {
    unwrap(await aiAgentsApi.testKey(id))
    setConfig((c:any) => ({...c,verifiedAt:new Date().toISOString()}))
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
    {loading ? <PanelState loading>Carregando conexão…</PanelState> : error ? <PanelState retry={() => void load()}>{error}</PanelState> : <>
      {choices.length > 1 && <label className="grid gap-2 text-sm">Conexão existente<select disabled={busy} className="rounded-lg border bg-background p-3" value={agent?.id || ''} onChange={e => { if (!pending || window.confirm('Descartar alterações não salvas?')) void act(() => select(choices.find(c => c.id === Number(e.target.value)))) }}>{choices.map(c => <option key={c.id} value={c.id}>{c.name}{c.isActive ? ' · Ativo' : ''}</option>)}</select></label>}
      {actionError && <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">{actionError}</div>}
      {panel === 'overview' && <>
        <section className="space-y-4 px-2 sm:px-4">
          <div className={connected ? "grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 sm:gap-3" : "flex flex-wrap items-center gap-3"}>
            {agent?.avatarUrl ? <img className="size-11 sm:size-14 rounded-full object-cover" alt="" src={agent.avatarUrl}/> :
              <span className="grid size-11 sm:size-14 place-items-center rounded-full bg-blue-50 text-primary"><Bot size={28}/></span>}
            <div className="min-w-0">
              <h3 className="break-words text-lg font-bold text-primary">{agent?.name || 'Assistente da clínica'}</h3>
              <p className="text-xs text-muted-foreground sm:text-sm">Atendimento pelo WhatsApp</p>
            </div>
            <StatusPill tone={agent?.isActive ? 'success' : 'neutral'}>
              {agent?.isActive ? 'Ativa' : connected ? 'Pausada' : 'Aguardando configuração'}
            </StatusPill>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-3 empty:hidden">
            {agent?.isActive ? <Button variant="outline" className="min-h-11" disabled={busy} onClick={() => void act(async () => {
              setAgent(unwrap(await aiAgentsApi.update(agent.id, { isActive: false })))
              toast({ title: 'Atendimento pausado' })
            })}><Pause/>Pausar assistente</Button> : connected && <>
              <p id="assistant-activation-terms" className="min-w-0 flex-1 basis-56 text-xs text-muted-foreground">Ao ativar, você autoriza o envio dos dados do atendimento à integração e os custos de uso.</p>
              <Button className="min-h-11" disabled={busy} aria-describedby="assistant-activation-terms" onClick={() => void act(async () => {
                setAgent(unwrap(await aiAgentsApi.activate(agent.id, true)))
                toast({ title: 'Assistente ativada' })
              })}><Play/>Ativar assistente</Button>
            </>}
          </div>
        </section>
        {agent && connected && <div className="divide-y border-y">
          <ToggleRow icon={CalendarDays} label="Agendamento automático" checked={Boolean(config.bookingEnabled)} disabled={busy}
            onChange={enabled => void act(async () => {
              await saveOperation(enabled)
              setConfig((current:any) => ({...current,bookingEnabled:enabled}))
              resetChat()
            })}>
            Usa os horários da <Link aria-label="Abrir agenda" className="underline underline-offset-2" to="/agenda">Agenda</Link>.
          </ToggleRow>
          <ActionRow icon={Users} label="Encaminhamento para a equipe" disabled={busy} onClick={() => setPanel('handoff')}/>
          <ActionRow icon={SlidersHorizontal} label="Preferências" disabled={busy} onClick={() => setPanel('preferences')}/>
        </div>}
        <ActionRow icon={Plug} label="Configurar integração" highlight disabled={busy} onClick={() => setPanel('technical')}/>
      </>}
      {panel !== 'overview' && <Button variant="ghost" disabled={busy} onClick={() => {
        setActionError('')
        if (pending && !window.confirm('Descartar alterações não salvas?')) return
        if (pending && agent) { void act(async () => { await select(agent); setPanel('overview') }); return }
        if (pending) { setConfig(empty); setDirty(false) }
        setAgendaToken('')
        setPanel('overview')
      }}><ArrowLeft className="mr-2 size-4" />Voltar ao atendimento</Button>}
      {panel === 'technical' && <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xl font-bold text-primary">Integração n8n</h3>
          <StatusPill tone={!dirty && config.verifiedAt && connected ? 'success' : 'neutral'}>
            {dirty ? 'Alterações pendentes' : connected ? config.verifiedAt ? 'Conectada' : 'Verificação pendente' : 'Sem conexão'}
          </StatusPill>
        </div>
        <label className="grid gap-2 text-sm font-semibold">Endereço do webhook
          <Input className="font-normal" type="url" disabled={busy} placeholder="https://exemplo.com/webhook/atendimento" value={config.n8nWebhookUrl || ''} onChange={e => change('n8nWebhookUrl', e.target.value.trim())}/>
        </label>
        <div className="space-y-2">
          <label className="text-sm font-semibold" htmlFor="integration-secret">Token de acesso</label>
          {config.hasN8nSecret && !editingSecret ? <div className="flex items-center justify-between rounded-lg border bg-slate-50 px-3">
            <span aria-label="Token salvo">••••••••••••</span>
            <Button disabled={busy} variant="ghost" onClick={() => setEditingSecret(true)}>Alterar</Button>
          </div> : <Input id="integration-secret" type="password" autoComplete="new-password" disabled={busy || config.removeN8nSecret}
            placeholder="Cole o token do n8n" value={config.n8nSecret || ''} onChange={e => change('n8nSecret',e.target.value.trim())}/>}
          {config.hasN8nSecret && config.n8nWebhookUrl !== savedUrl && !config.n8nSecret &&
            <p className="text-sm text-amber-800">Informe o token do novo endereço.</p>}
        </div>
        <div>
        <Disclosure icon={SlidersHorizontal} label="Configurações avançadas">
          <label className="grid gap-2">Limite de espera (s)<Input type="number" min={5} max={120} disabled={busy} value={config.n8nTimeoutSeconds ?? 60} onChange={e => change('n8nTimeoutSeconds',Number(e.target.value))}/></label>
          {config.hasN8nSecret && <label className="flex gap-2"><input type="checkbox" disabled={busy || !!config.n8nSecret} checked={!!config.removeN8nSecret} onChange={e => change('removeN8nSecret',e.target.checked)}/>Remover o token ao salvar</label>}
        <label className="grid gap-2 text-sm">Versão do contrato
          <select className="w-fit rounded-md border bg-background p-2" value={config.contractVersion} disabled={busy} onChange={e => change('contractVersion', e.target.value)}>
            <option value="1.0">1.0</option><option value="2.0">2.0</option>
          </select>
        </label>
        {config.contractVersion === '2.0' && <>
          <label className="flex gap-2 text-sm"><input type="checkbox" disabled={busy} checked={config.externalKnowledge} onChange={e => change('externalKnowledge', e.target.checked)} />Aceitar referências do RAG externo deste agente</label>
        </>}
        </Disclosure>
        <Disclosure icon={CalendarDays} label="Integração com a agenda">
          {config.contractVersion === '2.0' && <>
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
      {agent && config.hasN8nSecret && <section className="space-y-3">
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
      {!connected && <p>Salve a conexão para gerar um token de agenda.</p>}
      </Disclosure>
      <Disclosure icon={Activity} label="Testes e diagnóstico">
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" disabled={busy || dirty || !connected} onClick={() => void act(async () => { await verify(agent.id); toast({title:'Conexão verificada'}) })}>Testar workflow</Button>
          <a className="underline" href="/examples/sellclin-n8n.json" download>Baixar workflow de exemplo</a>
        </div>
        <Disclosure label="Como preparar o n8n">
          <p>Importe o exemplo, configure Header Auth com Authorization e Bearer seguido do token. Publique o fluxo e copie o endereço de produção.</p>
          <p>Retorne JSON com answer, qualify, slots ou handoff em Respond to Webhook. Para dividir a resposta, envie até 10 partes em messages. Deixe o envio pelo WhatsApp e as reservas com o SellClin.</p>
        </Disclosure>
      {agent && <section className="space-y-3">
        <h3 className="font-semibold">Diagnóstico de eventos de agenda</h3>
        <Button variant="outline" disabled={busy} onClick={() => void act(async () => setDiagnostics(unwrap(await aiAgentsApi.getAgendaDiagnostics(agent.id))))}>Consultar entregas</Button>
        {diagnostics && <p role="status" className="text-sm">{diagnostics.pending} pendentes · {diagnostics.failed} com falha</p>}
      </section>}
      <section className="space-y-4"><h3 className="flex items-center gap-2 font-semibold"><FlaskConical className="h-4 w-4" />Simulador de atendimento</h3><p className="text-sm text-muted-foreground">Experimente uma conversa com dados fictícios. O SellClin simula o agendamento sem reservar horários ou enviar mensagens pelo WhatsApp. A integração também precisa respeitar o modo de teste.</p>
        <div className="flex flex-wrap gap-2" aria-label="Sugestões de mensagem">{['Olá, como funciona o atendimento?', 'Quero marcar uma consulta', 'Quero falar com a equipe'].map(example => <Button key={example} type="button" className="min-h-11 whitespace-normal" variant="outline" disabled={busy || Boolean(testBlocked)} onClick={() => setMessage(example)}>{example}</Button>)}</div>
        <div aria-live="polite" className="max-h-80 min-h-24 space-y-3 overflow-auto rounded-lg bg-muted/30 p-3">{chat.length === 0 && <p className="text-sm text-muted-foreground">Envie uma mensagem para conferir o retorno do workflow.</p>}{chat.map((m, i) => <p key={i} className={`whitespace-pre-wrap rounded-lg border p-3 text-sm ${m.role === 'user' ? 'ml-8 bg-primary/5' : 'mr-8 bg-background'}`}><strong>{m.role === 'user' ? 'Você' : 'Assistente'}: </strong>{m.content}</p>)}</div>
        {handoff && <p className="text-sm text-amber-700">O workflow transferiu esta conversa à equipe. Reinicie para testar novamente.</p>}
        {testBlocked && <p role="status" className="text-sm text-amber-700">{testBlocked}</p>}<form className="flex gap-2" onSubmit={e => { e.preventDefault(); void testConversation() }}><Input aria-label="Mensagem de teste" value={message} onChange={e => setMessage(e.target.value)} maxLength={4000} className="min-h-11" placeholder="Digite uma mensagem de teste" /><Button className="min-h-11 min-w-11" type="submit" disabled={busy || Boolean(testBlocked) || !message.trim()}><Send className="h-4 w-4" /><span className="sr-only">Enviar teste</span></Button></form><Button variant="ghost" onClick={resetChat}>Reiniciar teste</Button>
      </section>
      </Disclosure>
      </div>
      <ActionBar>
        <Button disabled={busy || !dirty || !config.n8nWebhookUrl || (!config.removeN8nSecret && !config.n8nSecret && (!config.hasN8nSecret || config.n8nWebhookUrl !== savedUrl))}
          onClick={() => setConfirmSave(true)}><Check/>{busy ? 'Salvando…' : config.removeN8nSecret ? 'Remover token' : 'Salvar e verificar'}</Button>
      </ActionBar>
      <ConfirmAction open={confirmSave} onOpenChange={setConfirmSave} title={config.removeN8nSecret ? 'Remover token?' : 'Salvar integração?'} onConfirm={() => void act(save)}>
        {agent?.isActive && 'Salvar pausa a assistente até você reativá-la. '}
        {config.removeN8nSecret ? 'Será preciso informar outro token para conectar novamente.' : 'O n8n receberá dados de atendimento, contato e conhecimento da clínica. A verificação chama o fluxo em modo de teste. Confira se ele evita envios e reservas nesse modo.'}
      </ConfirmAction>
      </div>}
      {panel === 'handoff' && <section className="space-y-4">
        <h3 className="text-lg font-semibold">Encaminhamento para a equipe</h3>
          <p className="text-sm text-muted-foreground">Pedidos para falar com uma pessoa são encaminhados automaticamente. Você pode adicionar outras frases que devem chamar a equipe.</p>
          <label className="grid gap-2 text-sm font-medium">Frases adicionais
            <textarea className="min-h-24 rounded-md border bg-background p-3" value={(config.handoffTerms ?? []).join('\n')} disabled={busy || dirty} placeholder="Uma frase por linha, como: quero falar com uma pessoa" onChange={e => editOperation('handoffTerms', e.target.value.split('\n'))} />
          </label>

        <ActionBar><Button disabled={busy || !operationDirty} onClick={() => void act(saveOperation)}>Salvar alterações</Button></ActionBar>
      </section>}
      {panel === 'preferences' && <section className="space-y-4">
        <h3 className="text-lg font-semibold">Preferências</h3>
        <label className="grid gap-2 text-sm font-medium">Nome da assistente
          <Input value={name} maxLength={120} disabled={busy} onChange={e => { setName(e.target.value); setOperationDirty(true) }} />
        </label>
        <details className="rounded-lg border p-3">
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
        </details>
        {(config.contractVersion === "2.0" || remindersReady) && <h4 className="pt-2 font-semibold">Depois do agendamento</h4>}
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
            </div>) : null}
        </>}
        <ActionBar><Button disabled={busy || !operationDirty} onClick={() => void act(saveOperation)}>Salvar preferências</Button></ActionBar>
      </section>}
    </>}
  </div>
}
