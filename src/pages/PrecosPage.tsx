import { useState } from 'react'
import { ArrowRight } from 'lucide-react'
import { Link } from 'react-router-dom'
import { SiteNavbar } from '@/components/SiteNavbar'
import { SiteFooter } from '@/components/SiteFooter'

const plans = [
  { id: 'start', name: 'Start', description: 'Para organizar uma clínica.', monthly: 197, yearly: 1764 },
  { id: 'pro', name: 'Pro', description: 'Para atender pelo WhatsApp e acompanhar as metas.', monthly: 297, yearly: 2964 },
  { id: 'enterprise', name: 'Enterprise', description: 'Para gerenciar uma rede de clínicas.', monthly: 497, yearly: 4764 },
]

const differences = [
  ['Clínicas', '1', 'Até 3', 'Sem limite'],
  ['Usuários por clínica', 'Até 5', 'Até 10', 'Sem limite'],
  ['WhatsApp Oficial', '—', 'Incluído', 'Incluído'],
  ['Campanhas e metas', '—', 'Incluído', 'Incluído'],
  ['Treinamento e gestor de contas', '—', '—', 'Incluído'],
]

const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 })

export default function PrecosPage() {
  const [cycle, setCycle] = useState<'monthly' | 'yearly'>('yearly')
  return (
    <div className="min-h-screen bg-white text-slate-900">
      <SiteNavbar />
      <main className="mx-auto max-w-6xl space-y-12 px-5 pb-16 pt-28 sm:px-8 sm:pt-36">
        <header className="mx-auto max-w-2xl space-y-4 text-center">
          <h1 className="font-headline text-4xl font-bold tracking-tight sm:text-5xl">Planos SellClin</h1>
          <p className="text-slate-600">Todos os planos incluem clientes, leads, agenda, funil de vendas, tarefas e dashboard.</p>
          <div className="inline-flex rounded-xl bg-slate-100 p-1" role="group" aria-label="Forma de cobrança">
            {([['monthly', 'Mensal'], ['yearly', 'Anual']] as const).map(([value, name]) => (
              <button key={value} type="button" aria-pressed={cycle === value} onClick={() => setCycle(value)}
                className={`rounded-lg px-5 py-2 text-sm font-semibold transition ${cycle === value ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}>
                {name}
              </button>
            ))}
          </div>
        </header>

        <div className="grid gap-4 md:grid-cols-3">
          {plans.map(plan => (
            <article key={plan.id} className={`flex flex-col gap-4 rounded-2xl border p-6 ${plan.id === 'pro' ? 'border-orange-300 bg-orange-50/40' : 'border-slate-200'}`}>
              <div>
                <h2 className="font-headline text-xl font-bold">{plan.name}</h2>
                <p className="mt-1 text-sm text-slate-600">{plan.description}</p>
              </div>
              <div>
                <p className="text-3xl font-bold tracking-tight">{currency.format(plan[cycle])} <span className="text-sm font-medium text-slate-600">{cycle === 'yearly' ? '/ano' : '/mês'}</span></p>
                {cycle === 'yearly' && <p className="mt-1 text-sm text-slate-600">Equivale a {currency.format(plan.yearly / 12)} por mês</p>}
              </div>
              <Link to={`/cadastro?plan=${plan.id}&cycle=${cycle}`} className="mt-auto inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 text-sm font-semibold text-white transition hover:bg-slate-700">
                Escolher {plan.name} <ArrowRight size={16} />
              </Link>
            </article>
          ))}
        </div>

        <section aria-labelledby="comparar-planos" className="space-y-4">
          <h2 id="comparar-planos" className="font-headline text-2xl font-bold">O que muda entre os planos</h2>
          <div className="overflow-x-auto rounded-2xl border border-slate-200" tabIndex={0} role="region" aria-labelledby="comparar-planos">
            <table className="w-full min-w-[450px] border-collapse text-left text-sm">
              <thead className="bg-slate-50"><tr>
                <th scope="col" className="p-3 sm:p-4">Recurso</th>
                {plans.map(plan => <th scope="col" key={plan.id} className="p-3 sm:p-4">{plan.name}</th>)}
              </tr></thead>
              <tbody className="divide-y divide-slate-100">
                {differences.map(([label, ...values]) => <tr key={label}>
                  <th scope="row" className="p-3 font-medium sm:p-4">{label}</th>
                  {values.map((value, index) => <td key={plans[index].id} className="p-3 text-slate-600 sm:p-4">
                    {value === '—' ? <><span aria-hidden="true">—</span><span className="sr-only">Indisponível neste plano</span></> : value}
                  </td>)}
                </tr>)}
              </tbody>
            </table>
          </div>
          <Link to="/perguntas-frequentes" className="inline-flex items-center gap-2 text-sm font-semibold text-orange-700 hover:underline">
            Dúvidas sobre os planos <ArrowRight size={16} />
          </Link>
        </section>
      </main>
      <SiteFooter />
    </div>
  )
}
