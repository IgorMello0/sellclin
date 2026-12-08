import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertCircle, CreditCard } from 'lucide-react'
import { billingApi, type BillingStatus } from '@/lib/api'
import { useAuth } from '@/contexts/AuthContext'

export function BillingBanner() {
  const { professional, permissions } = useAuth()
  const [status, setStatus] = useState<BillingStatus | null>(null)

  useEffect(() => {
    let mounted = true
    billingApi.getStatus().then(response => {
      if (mounted) setStatus(response.success ? response.data : null)
    }).catch(() => {
      if (mounted) setStatus(null)
    })
    return () => { mounted = false }
  }, [professional?.companyId, permissions])

  if (!status || status.status === 'active') return null

  const isTrial = status.status === 'trialing'
  const message = isTrial
    ? `Restam ${status.daysRemaining} ${status.daysRemaining === 1 ? 'dia' : 'dias'} de teste.`
    : 'A assinatura desta clínica está inativa.'

  return (
    <div className="border-b border-orange-200/70 bg-orange-50 text-orange-950">
      <div className="mx-auto flex max-w-[1400px] flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm sm:px-6 lg:px-8">
        <div className="flex items-center gap-2 font-medium">
          {isTrial ? <CreditCard className="h-4 w-4" /> : <AlertCircle className="h-4 w-4" />}
          <span>{message}</span>
        </div>
        <Link to="/configuracoes?tab=perfil#assinatura" className="rounded-md px-2 py-1.5 text-xs font-bold text-orange-800 hover:bg-orange-100">Ver assinatura</Link>
      </div>
    </div>
  )
}
