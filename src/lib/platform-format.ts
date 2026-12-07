import type { PlatformClinic } from './platform-api'
export const planNames: Record<string, string> = { start: 'Start', pro: 'Pro', enterprise: 'Enterprise' }
export const methodNames: Record<string, string> = { pix: 'Pix', transferencia: 'Transferência', cartao: 'Cartão', boleto: 'Boleto', dinheiro: 'Dinheiro', link: 'Link de pagamento', outro: 'Outro' }
export const implementationNames: Record<string, string> = { not_started: 'Não iniciada', scheduled: 'Agendada', in_progress: 'Em andamento', completed: 'Concluída' }
export const moneyLabel = (cents: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100)
export const dateLabel = (date?: string | null) => date ? new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo' }).format(new Date(date)) : 'Sem data'
export const dateValue = (date?: string | null) => date ? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(date)) : ''
export const endOfDay = (value: string) => new Date(`${value}T23:59:59.999-03:00`).toISOString()
export function parseMoney(value: string) {
  const normalized = value.trim().replace(/\s/g, '')
  if (!/^\d+(?:,\d{1,2})?$/.test(normalized)) throw new Error('Informe o valor em reais, por exemplo 297,00, sem pontos de milhar.')
  const [whole, fraction = ''] = normalized.split(',')
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
  if (!Number.isSafeInteger(cents) || cents > 100000000) throw new Error('Valor acima do limite permitido.')
  return cents
}
export function whatsappSummary(clinic: PlatformClinic) {
  const profile = clinic.platformProfile
  return `Olá, ${profile?.contactName || clinic.owner?.name || 'tudo bem'}! Seguem os dados da sua contratação SellClin:\n\nClínica: ${clinic.name}\nPlano: ${planNames[clinic.subscription?.planCode || ''] || 'A confirmar'}\nPeriodicidade: ${clinic.subscription?.billingCycle === 'yearly' ? 'Anual' : 'Mensal'}\nValor contratado: ${profile?.priceCents != null ? moneyLabel(profile.priceCents) : 'A confirmar com a equipe'}\nAcesso liberado até: ${dateLabel(clinic.subscription?.accessEndsAt)}\nE-mail de acesso: ${clinic.owner?.email || 'A confirmar'}\n\nAcesse: https://sellclin.com/entrar\nNo primeiro acesso, crie sua senha pelo convite enviado pela equipe SellClin. Se precisar de ajuda, fale com a gente!`
}
