import { useEffect } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, Calendar, KanbanSquare, MessageCircle, Target } from 'lucide-react'
import { SiteNavbar } from '@/components/SiteNavbar'
import { SiteFooter } from '@/components/SiteFooter'
import { InteractiveAppBrowser } from '@/components/landing/InteractiveAppBrowser'

const benefits = [
  { title: 'Agenda', text: 'Organize avaliações e consultas em uma agenda compartilhada.', href: '/funcionalidades/agenda', icon: Calendar },
  { title: 'Vendas', text: 'Acompanhe cada lead, do primeiro contato à proposta.', href: '/funcionalidades/funil', icon: KanbanSquare },
  { title: 'WhatsApp Oficial', text: 'Atenda no SellClin e continue usando o WhatsApp Business no celular. No Pro e no Enterprise.', href: '/funcionalidades/campanhas', icon: MessageCircle },
  { title: 'Metas comerciais', text: 'Calcule quantos leads e vendas sua clínica precisa para atingir a meta. No Pro e no Enterprise.', href: '/funcionalidades/metas', icon: Target },
]

const planNames = [
  { name: 'Start', text: 'Agenda, clientes e funil para uma clínica.' },
  { name: 'Pro', text: 'WhatsApp Oficial, campanhas, metas e até três clínicas.' },
  { name: 'Enterprise', text: 'Gestão de rede com clínicas e usuários sem limite.' },
]

export default function Index() {
  useEffect(() => {
    const root = document.documentElement
    const savedTheme = localStorage.getItem('theme')
    root.classList.remove('dark')
    root.classList.add('light')
    return () => {
      root.classList.remove('light', 'dark')
      root.classList.add(savedTheme === 'dark' ? 'dark' : 'light')
    }
  }, [])

  return (
    <div className="min-h-screen overflow-x-hidden bg-white text-slate-900">
      <SiteNavbar />
      <main>
        <section className="mx-auto max-w-4xl space-y-6 px-5 pb-12 pt-28 text-center sm:pt-36">
          <h1 className="font-headline text-4xl font-bold tracking-tight sm:text-6xl">
            Organize o atendimento e as vendas da sua clínica
          </h1>
          <p className="mx-auto max-w-xl text-base text-slate-600 sm:text-lg">
            Reúna agenda, contatos e propostas para que a equipe saiba quem atender e qual é o próximo passo.
          </p>
          <div className="flex flex-wrap justify-center gap-3">
            <Link to="/cadastro" className="rounded-xl bg-orange-700 px-5 py-3 text-sm font-semibold text-white hover:bg-orange-800">Criar conta</Link>
            <Link to="/precos" className="rounded-xl border border-slate-200 px-5 py-3 text-sm font-semibold hover:bg-slate-50">Ver planos</Link>
          </div>
        </section>

        <InteractiveAppBrowser />

        <section className="mx-auto max-w-6xl space-y-5 px-5 py-14 sm:px-8">
          <h2 className="font-headline text-2xl font-bold sm:text-3xl">O que a equipe faz no SellClin</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {benefits.map(({ title, text, href, icon: Icon }) => (
              <Link key={title} to={href} className="flex flex-col gap-3 rounded-2xl border border-slate-200 p-5 transition hover:border-orange-400">
                <Icon size={20} className="text-orange-700" />
                <h3 className="flex items-center justify-between gap-2 font-semibold">{title} <ArrowRight className="size-4 shrink-0" /></h3>
                <p className="text-sm leading-relaxed text-slate-600">{text}</p>
              </Link>
            ))}
          </div>
        </section>

        <section id="planos" className="scroll-mt-20 bg-slate-50 py-14">
          <div className="mx-auto max-w-6xl space-y-5 px-5 sm:px-8">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-headline text-2xl font-bold sm:text-3xl">Planos</h2>
              <Link to="/precos" className="inline-flex items-center gap-2 text-sm font-semibold text-orange-700 hover:underline">Comparar preços e recursos <ArrowRight size={16} /></Link>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              {planNames.map(({ name, text }) => <div key={name} className="rounded-2xl border border-slate-200 bg-white p-5">
                <h3 className="font-semibold">{name}</h3>
                <p className="mt-1 text-sm text-slate-600">{text}</p>
              </div>)}
            </div>
          </div>
        </section>

        <section id="sobre" className="mx-auto max-w-6xl px-5 py-10 sm:px-8">
          <Link to="/sobre" className="inline-flex items-center gap-2 text-sm font-semibold text-slate-700 hover:underline">
            Conheça a história da SellClin <ArrowRight size={16} />
          </Link>
        </section>
      </main>
      <SiteFooter />
    </div>
  )
}
