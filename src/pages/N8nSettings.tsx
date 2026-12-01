import { useEffect, useState } from 'react'
import { CheckCircle2, FlaskConical, Pause, Play, Save, Send, Workflow } from 'lucide-react'
import { aiAgentsApi } from '@/lib/api'
import WorkflowConnection from '@/components/bots/WorkflowConnection'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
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
  const [bookingRules, setBookingRules] = useState<string | null>(null)
  function resetChat() { setChat([]); setState({}); setHandoff(false); setApproved(false) }
  async function select(item: any, c?: any) {
    const settings = c || unwrap(await aiAgentsApi.getConfig(item.id))
    setAgendaToken('')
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
      current = unwrap(await aiAgentsApi.create({ name: 'Atendimento n8n', basePrompt: 'Siga as regras do workflow da clínica e encaminhe à equipe quando necessário.' }))
      setAgent(current)
    }
    unwrap(await aiAgentsApi.saveConfig(current.id, { ...config, executionMode: 'n8n' }))
    await select({ ...current, isActive: false })
    toast({ title: 'Conexão salva', description: 'Teste o workflow e uma conversa antes de ativar.' })
  }
  const testBlocked = dirty ? 'Salve as alterações da conexão antes de testar.' : !agent || !config.hasN8nSecret ? 'Cadastre e salve a URL e o token do workflow para testar.' : handoff ? 'Reinicie o teste para iniciar outra conversa.' : ''
  const activationBlocked = dirty ? 'Salve as alterações e teste novamente.' : !config.playgroundAt ? 'Envie uma mensagem no teste de conversa e aguarde uma resposta válida antes de ativar.' : !config.verifiedAt ? 'Valide a conexão antes de ativar.' : !approved ? 'Confirme a aprovação abaixo para ativar.' : ''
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
    <header className="flex items-start gap-3"><div className="rounded-xl bg-primary/10 p-3"><Workflow className="h-6 w-6 text-primary" /></div><div><h2 className="text-2xl font-semibold">Atendimento com n8n</h2><p className="mt-2 text-sm text-muted-foreground">Conecte o workflow desta clínica. O SellClin recebe as mensagens e envia as respostas pelo WhatsApp.</p></div></header>
    {loading ? <p role="status">Carregando conexão…</p> : error ? <div role="alert" className="space-y-3 rounded-xl border border-destructive/30 p-4"><p>{error}</p><Button variant="outline" onClick={() => void load()}>Tentar novamente</Button></div> : <>
      {choices.length > 1 && <label className="grid gap-2 text-sm">Conexão existente<select disabled={busy} className="rounded-lg border bg-background p-3" value={agent?.id || ''} onChange={e => { if (!dirty || window.confirm('Descartar alterações não salvas?')) void act(() => select(choices.find(c => c.id === Number(e.target.value)))) }}>{choices.map(c => <option key={c.id} value={c.id}>{c.name}{c.isActive ? ' · Ativo' : ''}</option>)}</select></label>}
      {actionError && <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">{actionError}</div>}
      <WorkflowConnection config={config} dirty={dirty} busy={busy} n8nOnly change={change} test={() => void act(async () => { unwrap(await aiAgentsApi.testKey(agent.id)); setConfig((c: any) => ({ ...c, verifiedAt: new Date().toISOString() })); toast({ title: 'Workflow validado' }) })} />
      <section className="space-y-4 rounded-xl border bg-card p-5">
        <label className="grid gap-2 text-sm">Versão do contrato
          <select className="w-fit rounded-md border bg-background p-2" value={config.contractVersion} disabled={busy} onChange={e => change('contractVersion', e.target.value)}>
            <option value="1.0">1.0</option><option value="2.0">2.0</option>
          </select>
        </label>
        {config.contractVersion === '2.0' && <>
          <label className="flex gap-2 text-sm"><input type="checkbox" disabled={busy} checked={config.externalKnowledge} onChange={e => change('externalKnowledge', e.target.checked)} />Aceitar referências do RAG externo deste agente</label>
          <label className="flex gap-2 text-sm"><input type="checkbox" disabled={busy} checked={Boolean(config.agendaAccess?.patientRead)} onChange={e => change('agendaAccess', { ...config.agendaAccess, patientRead: e.target.checked })} />Permitir consultar agendamentos do paciente da conversa</label>
          <label className="flex gap-2 text-sm"><input type="checkbox" disabled={busy} checked={Boolean(config.agendaAccess?.nativeSdrTask)} onChange={e => change('agendaAccess', { ...config.agendaAccess, nativeSdrTask: e.target.checked })} />Criar tarefa da SDR no SellClin após a confirmação</label>
          <label className="grid gap-2 text-sm">IDs dos serviços liberados (separados por espaço)
            <Input key={agent?.id || 'new'} defaultValue={config.agendaAccess?.serviceIds?.join(' ') || ''} disabled={busy}
              placeholder="Em branco libera o catálogo ativo"
              onChange={e => change('agendaAccess', { ...config.agendaAccess, serviceIds: e.target.value.trim() ? e.target.value.trim().split(/\s+/).map(Number) : undefined })} />
          </label>
          <label className="grid gap-2 text-sm">URL do webhook de eventos de agenda
            <Input type="url" value={config.eventWebhookUrl} disabled={busy} onChange={e => change('eventWebhookUrl', e.target.value)} />
          </label>
          {config.eventWebhookUrl && <>
            <label className="grid gap-2 text-sm">Token do webhook de confirmação
              <Input type="password" autoComplete="new-password" value={config.eventWebhookSecret} disabled={busy} placeholder={config.hasEventWebhookSecret ? 'Token salvo com segurança' : ''} onChange={e => change('eventWebhookSecret', e.target.value)} />
            </label>
            <label className="flex gap-2 text-sm"><input type="checkbox" checked={config.eventIncludePhone} disabled={busy} onChange={e => change('eventIncludePhone', e.target.checked)} />Incluir telefone na confirmação para contato da SDR</label>
            <label className="flex gap-2 text-sm"><input type="checkbox" checked={Boolean(config.appointmentFollowUp)} disabled={busy}
              onChange={e => change('appointmentFollowUp', e.target.checked ? {} : null)} />Configurar lembretes e acompanhamento</label>
            {config.appointmentFollowUp && <div className="grid gap-3 sm:grid-cols-3">
              {([['previousDay', 'No dia anterior'], ['sameDay', 'No dia da consulta'], ['afterCompleted', 'No dia seguinte à consulta concluída']] as const).map(([key, label]) =>
                <label className="grid gap-1 text-sm" key={key}>{label}
                  <Input type="time" value={config.appointmentFollowUp[key] || ''} disabled={busy} onChange={e => change('appointmentFollowUp', { ...config.appointmentFollowUp, [key]: e.target.value || null })} />
                </label>)}
              <label className="grid gap-1 text-sm sm:col-span-3">Mensagem aprovada para falha do workflow
                <Input maxLength={1000} value={config.appointmentFollowUp.fallbackReply || ''} disabled={busy} onChange={e => change('appointmentFollowUp', { ...config.appointmentFollowUp, fallbackReply: e.target.value || undefined })} />
              </label>
              <label className="grid gap-1 text-sm sm:col-span-3">ID do template aprovado de lembrete da Meta
                <Input type="number" min="1" value={config.appointmentFollowUp.reminderTemplateId || ''} disabled={busy} onChange={e => change('appointmentFollowUp', { ...config.appointmentFollowUp, reminderTemplateId: e.target.value ? Number(e.target.value) : undefined })} />
              </label>
            </div>}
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
      <section className="space-y-3 rounded-xl border bg-card p-5">
        <h3 className="font-semibold">Regras de agenda da clínica</h3>
        <p className="text-sm text-muted-foreground">Ao salvar, a agenda automática só oferece serviços vinculados a especialistas com escala cadastrada. A agenda manual sinaliza exceções.</p>
        {bookingRules === null ? <Button variant="outline" disabled={busy} onClick={() => void act(async () => {
          setBookingRules(JSON.stringify(unwrap(await aiAgentsApi.getBookingRules()) || initialRules, null, 2))
        })}>Carregar regras</Button> : <>
          <label className="grid gap-2 text-sm">Configuração JSON
            <textarea className="min-h-64 rounded-md border bg-background p-3 font-mono text-sm" value={bookingRules} disabled={busy} onChange={e => setBookingRules(e.target.value)} spellCheck={false} />
          </label>
          <Button variant="outline" disabled={busy} onClick={() => void act(async () => {
            let rules: unknown
            try { rules = JSON.parse(bookingRules) } catch { throw new Error('Confira o formato JSON das regras de agenda.') }
            const result = unwrap(await aiAgentsApi.saveBookingRules(rules))
            setBookingRules(JSON.stringify(result, null, 2))
            toast({ title: 'Regras de agenda salvas' })
          })}>Salvar regras de agenda</Button>
        </>}
      </section>
      <section className="space-y-4 rounded-xl border bg-card p-5"><h3 className="flex items-center gap-2 font-semibold"><FlaskConical className="h-4 w-4" />Teste de conversa</h3><p className="text-sm text-muted-foreground">Depois de salvar, envie uma mensagem. A conexão será validada automaticamente no primeiro envio. Esta simulação não envia WhatsApp nem altera o CRM. O workflow deve respeitar o modo de teste.</p>
        <div aria-live="polite" className="max-h-80 min-h-24 space-y-3 overflow-auto rounded-lg bg-muted/30 p-3">{chat.length === 0 && <p className="text-sm text-muted-foreground">Envie uma mensagem para conferir o retorno do workflow.</p>}{chat.map((m, i) => <p key={i} className={`whitespace-pre-wrap rounded-lg border p-3 text-sm ${m.role === 'user' ? 'ml-8 bg-primary/5' : 'mr-8 bg-background'}`}><strong>{m.role === 'user' ? 'Você' : 'n8n'}: </strong>{m.content}</p>)}</div>
        {handoff && <p className="text-sm text-amber-700">O workflow transferiu esta conversa à equipe. Reinicie para testar novamente.</p>}
        {testBlocked && <p role="status" className="text-sm text-amber-700">{testBlocked}</p>}<form className="flex gap-2" onSubmit={e => { e.preventDefault(); void testConversation() }}><Input aria-label="Mensagem de teste" value={message} onChange={e => setMessage(e.target.value)} maxLength={4000} placeholder="Digite uma mensagem de teste" /><Button type="submit" disabled={busy || Boolean(testBlocked) || !message.trim()}><Send className="h-4 w-4" /><span className="sr-only">Enviar teste</span></Button></form><Button variant="ghost" onClick={resetChat}>Reiniciar teste</Button>
      </section>
      <section className="space-y-4 rounded-xl border bg-card p-5"><h3 className="flex items-center gap-2 font-semibold"><CheckCircle2 className="h-4 w-4" />Atendimento no WhatsApp</h3><p className="text-sm text-muted-foreground">Uma conexão ativa por clínica. Ao ativar, o atendimento automático anterior é desativado. Conversas assumidas pela equipe continuam com atendimento humano.</p>{!agent?.isActive && activationBlocked && <p role="status" className="text-sm text-amber-700">{activationBlocked}</p>}{agent?.isActive ? <Button variant="outline" disabled={busy} onClick={() => void act(async () => { const bot = unwrap(await aiAgentsApi.update(agent.id, { isActive: false })); setAgent(bot) })}><Pause className="mr-2 h-4 w-4" />Desativar atendimento</Button> : <><label className="flex gap-2 text-sm"><input type="checkbox" checked={approved} onChange={e => setApproved(e.target.checked)} />Revisei o teste e aprovo o envio dos dados da clínica ao workflow e os custos envolvidos.</label><Button disabled={busy || dirty || !agent || !config.verifiedAt || !config.playgroundAt || !approved} onClick={() => void act(async () => { setAgent(unwrap(await aiAgentsApi.activate(agent.id))); toast({ title: 'Atendimento n8n ativado' }) })}><Play className="mr-2 h-4 w-4" />Ativar atendimento n8n</Button></>}</section>
    </>}
  </div>
}
