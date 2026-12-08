import { useEffect, useState } from 'react'
import { CreditCard } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Button, buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { billingApi, type BillingCycle, type BillingStatus, type BillingUsage } from '@/lib/api'
import { useToast } from '@/hooks/use-toast'

const planNames: Record<string, string> = { start: 'Start', pro: 'Pro', enterprise: 'Enterprise' }
const statusLabels: Record<string, string> = {
  active: 'Ativo', trialing: 'Em teste', payment_pending: 'Pagamento pendente',
  expired: 'Acesso encerrado', canceled: 'Cancelado', suspended: 'Suspenso',
}
const cycleName = (cycle: BillingCycle) => cycle === 'yearly' ? 'Anual' : 'Mensal'
const dateLabel = (date: string) => new Date(date).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })

export function BillingSettingsView({ clinicName, refreshPermissions }: { clinicName?: string; refreshPermissions: () => Promise<void> }) {
  const { toast } = useToast()
  const [status, setStatus] = useState<BillingStatus | null>(null)
  const [usage, setUsage] = useState<BillingUsage | null>(null)
  const [loading, setLoading] = useState(true)
  const [working, setWorking] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)

  async function loadBilling() {
    setLoading(true)
    try {
      const response = await billingApi.getStatus()
      if (!response.success || !response.data) throw new Error(response.error?.message)
      setStatus(response.data)
      if (response.data.canManageBilling) {
        const details = await billingApi.getUsage().catch(() => null)
        setUsage(details?.success ? details.data : null)
      }
    } catch {
      setStatus(null)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void loadBilling() }, [])

  const recurring = status?.status === 'active' && Boolean(status.abacateSubscriptionId)
  const canCancelTrial = status?.accessSource === 'trial' && ['trialing', 'payment_pending', 'expired'].includes(status.status)
  const canChangePlan = status?.canManageBilling && recurring && status.planCode !== 'enterprise'
  const canCheckout = status?.canManageBilling && ['trialing', 'payment_pending', 'expired', 'canceled'].includes(status.status)
  const cancelLabel = recurring ? 'Cancelar assinatura' : 'Cancelar teste'

  async function run(action: () => Promise<void>) {
    setWorking(true)
    try {
      await action()
    } catch (error) {
      toast({
        title: 'Não foi possível concluir',
        description: error instanceof Error ? error.message : 'Tente novamente.',
        variant: 'destructive',
      })
    } finally {
      setWorking(false)
    }
  }

  async function cancel() {
    if (!status?.canManageBilling || (!recurring && !canCancelTrial)) return
    await run(async () => {
      const response = recurring ? await billingApi.cancelSubscription() : await billingApi.cancelTrial()
      if (!response.success) throw new Error(response.error?.message || 'Não foi possível cancelar.')
      setConfirmOpen(false)
      toast({ title: recurring ? 'Assinatura cancelada' : 'Teste cancelado' })
      await Promise.all([loadBilling(), refreshPermissions()])
    })
  }

  async function changePlan(planCode: string, billingCycle: BillingCycle) {
    await run(async () => {
      const response = await billingApi.changePlan(planCode, billingCycle)
      if (!response.success) throw new Error(response.error?.message || 'Não foi possível alterar o plano.')
      toast({ title: 'Alteração agendada', description: 'A troca será aplicada no próximo ciclo de cobrança.' })
      await loadBilling()
    })
  }

  return <Card id="assinatura" className="scroll-mt-24 rounded-3xl shadow-sm">
    <CardHeader className="border-b pb-4">
      <CardTitle className="flex items-center gap-2 text-lg text-primary"><CreditCard className="size-5 text-secondary" /> Plano e assinatura</CardTitle>
    </CardHeader>
    <CardContent className="space-y-4 pt-5">
      {loading ? <p role="status" className="text-sm text-muted-foreground">Carregando assinatura…</p> : !status ?
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="alert" className="text-sm text-muted-foreground">Não foi possível consultar a assinatura.</p>
          <Button variant="outline" size="sm" onClick={() => void loadBilling()}>Tentar novamente</Button>
        </div> : <>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-lg font-semibold">SellClin {planNames[status.planCode] ?? status.planCode}</h3>
              <span className="rounded-full bg-muted px-2.5 py-1 text-xs font-medium">{statusLabels[status.status] ?? 'A verificar'}</span>
            </div>
            {clinicName && <p className="mt-1 text-sm text-muted-foreground">{clinicName}</p>}
            {status.coveredBySharedPlan ?
              <p className="mt-1 text-sm text-muted-foreground">Esta unidade está coberta pela assinatura de outra clínica da rede.</p> :
              <p className="mt-1 text-sm text-muted-foreground">
                {status.status === 'trialing' ? 'Teste até ' + dateLabel(status.trialEndsAt) :
                  status.accessSource === 'manual' ? (status.manualAccessEndsAt ? 'Acesso contratado até ' + dateLabel(status.manualAccessEndsAt) : 'Acesso por contratação manual') :
                  cycleName(status.billingCycle) + (recurring && status.currentPeriodEndsAt ? ' · Renova em ' + dateLabel(status.currentPeriodEndsAt) : '')}
              </p>}
          </div>
          {status.canManageBilling && status.planChangeStatus === 'PENDING' && status.pendingPlanCode && <p className="text-sm">
            Alteração agendada para {planNames[status.pendingPlanCode] ?? status.pendingPlanCode}{status.pendingBillingCycle ? ' · ' + cycleName(status.pendingBillingCycle) : ''}.
          </p>}
          {status.canManageBilling && <div className="flex flex-wrap gap-2">
            {canCheckout && <Button disabled={working} onClick={() => void run(async () => {
              const response = await billingApi.createCheckout(status.planCode, status.billingCycle)
              if (!response.success || !response.data?.checkoutUrl) throw new Error(response.error?.message || 'Não foi possível abrir o checkout.')
              window.location.href = response.data.checkoutUrl
            })}>Ativar plano</Button>}
            {canCheckout && <Link className={buttonVariants({ variant: 'outline' })} to="/escolher-plano">Ver planos</Link>}
            {canChangePlan && <>
              <Button variant="outline" disabled={working} onClick={() => void changePlan(status.planCode === 'pro' ? 'start' : 'pro', status.billingCycle)}>
                Trocar para {status.planCode === 'pro' ? 'Start' : 'Pro'}
              </Button>
              <Button variant="outline" disabled={working} onClick={() => void changePlan(status.planCode, status.billingCycle === 'yearly' ? 'monthly' : 'yearly')}>
                Mudar para ciclo {status.billingCycle === 'yearly' ? 'mensal' : 'anual'}
              </Button>
            </>}
            {(recurring || canCancelTrial) && <Button variant="outline" className="text-destructive" disabled={working} onClick={() => setConfirmOpen(true)}>
              {cancelLabel}
            </Button>}
          </div>}
          {status.canManageBilling && (usage || status.modules.length > 0) && <details className="rounded-xl border p-3">
            <summary className="cursor-pointer text-sm font-medium">Ver limites e recursos</summary>
            {usage && <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
              <div><dt className="text-muted-foreground">Usuários na clínica</dt><dd>{usage.users.used} / {usage.users.limit ?? 'ilimitado'}</dd></div>
              <div><dt className="text-muted-foreground">Clínicas</dt><dd>{usage.clinics.used} / {usage.clinics.limit ?? 'ilimitado'}</dd></div>
            </dl>}
            {!!status.modules.length && <ul className="mt-3 flex flex-wrap gap-2">{status.modules.map(module =>
              <li key={module.code} className="rounded-full bg-muted px-3 py-1 text-xs">{module.name}</li>
            )}</ul>}
          </details>}
        </>}
    </CardContent>
    <Dialog open={confirmOpen} onOpenChange={open => { if (!working) setConfirmOpen(open) }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{cancelLabel}?</DialogTitle>
          <DialogDescription>{recurring
            ? 'O cancelamento interrompe as cobranças futuras e encerra o acesso aos recursos da assinatura.'
            : 'O teste termina agora e os módulos do teste ficam indisponíveis.'}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" disabled={working} onClick={() => setConfirmOpen(false)}>Voltar</Button>
          <Button variant="destructive" disabled={working} onClick={() => void cancel()}>
            {working ? 'Cancelando…' : 'Confirmar cancelamento'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </Card>
}
