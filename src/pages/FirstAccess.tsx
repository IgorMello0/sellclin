import { FormEvent, useEffect, useState } from 'react'
import { CheckCircle2, Loader2, LockKeyhole } from 'lucide-react'
import { Button, buttonVariants } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { firstAccessRequest } from '@/lib/platform-api'

export default function FirstAccess() {
  const [token] = useState(() => new URLSearchParams(window.location.search).get('token') || '')
  const [account, setAccount] = useState<{ email: string; name: string; companyName: string } | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [complete, setComplete] = useState(false)
  useEffect(() => {
    const robots = document.createElement('meta'); robots.name = 'robots'; robots.content = 'noindex,nofollow'; document.head.append(robots)
    const referrer = document.createElement('meta'); referrer.name = 'referrer'; referrer.content = 'no-referrer'; document.head.append(referrer)
    let current = true
    if (!token) { setError('O convite está incompleto. Peça um novo envio à equipe SellClin.'); setLoading(false) }
    else firstAccessRequest<typeof account>('inspect', { token }).then(data => { if (current) setAccount(data) })
      .catch(e => { if (current) setError(e.message) }).finally(() => { if (current) setLoading(false) })
    return () => { current = false; robots.remove(); referrer.remove() }
  }, [token])
  async function activate(event: FormEvent) {
    event.preventDefault(); setError('')
    if (password !== confirmation) return setError('As senhas precisam ser iguais.')
    if (password.length < 6 || new TextEncoder().encode(password).length > 72) return setError('Use pelo menos 6 caracteres e no máximo 72 bytes na senha.')
    setBusy(true)
    try {
      await firstAccessRequest('activate', { token, password })
      setPassword(''); setConfirmation(''); setComplete(true)
      window.history.replaceState(window.history.state, '', '/primeiro-acesso')
    } catch (e) { setError(e instanceof Error ? e.message : 'Não foi possível ativar. Tente novamente.') }
    finally { setBusy(false) }
  }
  return <main className="min-h-screen bg-slate-50 px-5 py-12 text-slate-900 flex items-center justify-center">
    <section className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-7 sm:p-9" aria-labelledby="first-title">
      <p className="mb-8 text-2xl font-bold text-[#0b1f44]">Sell<span className="text-orange-600">Clin</span></p>
      {complete ? <><CheckCircle2 className="mb-5 h-9 w-9 text-emerald-600" /><h1 id="first-title" className="text-2xl font-bold">Seu acesso está pronto!</h1><p className="mt-3 mb-6 text-slate-600">Entre com {account?.email} e a senha que acabou de criar.</p><a href="/entrar" className={buttonVariants({ className: 'w-full' })}>Entrar na SellClin</a></> : <>
        <LockKeyhole className="mb-5 h-8 w-8 text-orange-600" /><h1 id="first-title" className="text-2xl font-bold">Bem-vindo à SellClin</h1>
        <p className="mt-3 text-sm leading-6 text-slate-600">Crie sua senha para ativar o acesso de proprietário à sua clínica.</p>
        {loading && <p role="status" className="mt-6 flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" />Conferindo seu convite…</p>}
        {account && <form onSubmit={activate} className="mt-6 space-y-5">
          <div className="rounded-xl bg-slate-50 p-4 text-sm"><p className="font-semibold">{account.companyName}</p><p className="mt-1 text-slate-600">Responsável: {account.name}</p></div>
          <div><label htmlFor="access-email" className="text-sm font-medium">Seu e-mail de acesso</label><Input id="access-email" className="mt-2" type="email" readOnly value={account.email} autoComplete="username" /></div>
          <div><label htmlFor="first-password" className="text-sm font-medium">Crie sua senha</label><Input id="first-password" className="mt-2" type="password" autoComplete="new-password" required minLength={6} value={password} onChange={e => setPassword(e.target.value)} /><p className="mt-2 text-xs text-slate-600">Use pelo menos 6 caracteres.</p></div>
          <div><label htmlFor="first-confirm" className="text-sm font-medium">Confirme sua senha</label><Input id="first-confirm" className="mt-2" type="password" autoComplete="new-password" required value={confirmation} onChange={e => setConfirmation(e.target.value)} /></div>
          <Button className="w-full" disabled={busy}>{busy ? 'Ativando acesso…' : 'Criar senha e ativar acesso'}</Button>
        </form>}
        {error && <p role="alert" className="mt-5 text-sm leading-6 text-red-700">{error}</p>}
        {!account && !loading && <a href="/entrar" className="mt-6 inline-block text-sm font-medium underline">Voltar para entrar</a>}
      </>}
    </section>
  </main>
}
