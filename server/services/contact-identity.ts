import { type Prisma, type Lead } from '@prisma/client'

export type Scope = { companyId: number; phoneNumberId: string; wabaId: string }
type Db = Prisma.TransactionClient
type Source = 'profile' | 'patient' | 'directory' | 'record'
type Candidate = { source: Source; name: string; at: number; key?: string }
const rank = { profile: 1, patient: 2, directory: 3, record: 4 }
export function usableName(value: unknown) {
  if (typeof value !== 'string') return ''
  const text = value.trim().replace(/\s+/g, ' ')
  return text.length <= 120 && /\p{L}/u.test(text) && !/^(contato whatsapp|sem nome|desconhecido|null|undefined)$/i.test(text)
    && !/[\x00-\x1f<>]|https?:\/\//i.test(text) ? text : ''
}

export function patientName(value: unknown, message: string, previous = '') {
  const name = usableName(value)
  if (!/^[\p{L}\p{M}][\p{L}\p{M}'’-]*( [\p{L}\p{M}'’-]+){0,5}$/u.test(name) ||
      /^(sim|não|nao|oi|olá|ola|bom dia|boa tarde|boa noite|obrigad[oa]|ok|tudo bem|eu|ninguém)$/i.test(name)) return ''
  const text = message.trim().replace(/\s+/g, ' ').replace(/[.!?,]+$/, '')
  const intro = text.match(/^(?:(?:oi|olá|bom dia|boa tarde|boa noite)[,! ]+)?(?:me chamo|meu nome (?:é|e)|pode me chamar de|eu sou (?:a |o )?) *(.+)$/i)
  if (!intro && !/(?:seu nome|como (?:posso |devo )?(?:te |lhe )?chamar|como (?:você|voce) se chama)/i.test(previous)) return ''
  if (/\b(?:meu|minha|filho|filha|esposa|esposo|marido|irmão|irmã|mãe|pai|paciente|para|quero|gostaria|preciso|chama)\b/iu.test(name)) return ''
  if (!intro && /filh[oa]|paciente|espos[ao]|responsável/i.test(previous)) return ''
  return (intro?.[1] || text).toLowerCase() === name.toLowerCase() ? name : ''
}

export function phoneKeys(raw: string) {
  let digits = raw.replace(/\D/g, '')
  if (!raw.trim().startsWith('+') && /^([1-9]\d)\d{8,9}$/.test(digits)) digits = '55' + digits
  const br = /^55[1-9]\d\d{8,9}$/.test(digits)
  const local = digits.slice(2)
  const alt = /^55[1-9]\d9[6-9]\d{7}$/.test(digits) ? digits.slice(0,4) + digits.slice(5)
    : /^55[1-9]\d[6-9]\d{7}$/.test(digits) ? digits.slice(0,4) + '9' + digits.slice(4) : ''
  return { digits, exact: br ? [digits, local] : [digits], all: [digits, ...(br ? [local] : []), ...(alt ? [alt, alt.slice(2)] : [])] }
}

export function matching<T extends {phone: string | null}>(phone: string, rows: T[]) {
  const keys = phoneKeys(phone)
  const exact = rows.filter(r => r.phone && phoneKeys(r.phone).digits === keys.digits)
  return exact.length ? exact : rows.filter(r => r.phone && keys.all.includes(phoneKeys(r.phone).digits))
}

type Target = Pick<Lead, 'id' | 'companyId' | 'name' | 'phone' | 'contactIdentity' | 'updatedAt'>
export function canName(lead: Target, candidate: Candidate) {
  const old = lead.contactIdentity as Candidate | null
  if (!usableName(candidate.name) || !Number.isFinite(candidate.at)) return false
  if (!old) return !lead.name?.trim() || /^contato whatsapp$/i.test(lead.name.trim())
  if (!Object.hasOwn(rank, old.source) || old.name !== lead.name) return false
  if (old.source === 'directory' && old.key !== candidate.key) return false
  return rank[candidate.source] > rank[old.source] ||
    (candidate.source === old.source && candidate.at > old.at)
}

export async function applyName(db: Pick<Db,'lead'>, lead: Target, candidate: Candidate, automatic = false) {
  if (!canName(lead, candidate)) return false
  const update = await db.lead.updateMany({
    where: { id: lead.id, companyId: lead.companyId, name: lead.name, phone: lead.phone, updatedAt: lead.updatedAt, ...(automatic ? { tags: { has: "whatsapp-auto" } } : {}) },
    data: { name: candidate.name, contactIdentity: candidate },
  })
  return update.count === 1
}

export type ContactChange = { key: string; phone: string | null; userId: string | null; name: string | null; at: number }
export function parseChange(item: any): ContactChange | null {
  const c = item?.contact
  if (item?.type !== 'contact' || !c || !['add','remove'].includes(item.action)) return null
  const phone = typeof c.phone_number === 'string' && /^\+?\d{8,15}$/.test(c.phone_number) ? c.phone_number.replace(/^\+/, '') : null
  const userId = typeof c.user_id === 'string' && /^[\w.:-]{1,160}$/.test(c.user_id) ? c.user_id : null
  const at = Number(item.metadata?.timestamp) * 1000
  const name = item.action === 'remove' ? null : usableName(c.full_name) || usableName(c.first_name)
  if ((!phone && !userId) || !Number.isSafeInteger(at) || at <= 0 || at > Date.now() + 300000 || name === '') return null
  return { key: userId ? 'id:' + userId : 'tel:' + phone, userId, phone, at, name }
}

export function directoryName(scope: Scope, row: { contactKey: string; name: string | null; changedAt: Date }): Candidate | null {
  const name = usableName(row.name)
  return name ? { name, source: 'directory', at: +row.changedAt, key: JSON.stringify([scope.wabaId,scope.phoneNumberId,row.contactKey]) } : null
}

export async function lookupName(db: Pick<Db,'whatsAppContact'>, scope: Scope, phone: string, userId?: string) {
  const rows = await db.whatsAppContact.findMany({ where: { ...scope, name: { not: null },
    OR: [{ phone: { in: phoneKeys(phone).all } }, ...(userId ? [{ userId }] : [])] } })
  const byId = userId && rows.filter(r => r.userId === userId)
  const found = byId && byId.length ? byId : matching(phone, rows)
  if (found.length !== 1 || (userId && found[0].userId && found[0].userId !== userId)) return null
  if (byId && byId.length && found[0].phone && !matching(phone, found).length) return null
  return directoryName(scope, found[0])
}

export async function storeChange(tx: Db, scope: Scope, item: ContactChange, source = 'coex') {
  const keys = { ...scope, contactKey: item.key }
  let prior = await tx.whatsAppContact.findUnique({ where: { companyId_phoneNumberId_wabaId_contactKey: keys } })
  // A phone-only file entry can later gain a Meta identifier, or an edit can omit it.
  if (!prior && (item.phone || item.userId)) {
    const aliases = await tx.whatsAppContact.findMany({ where: { ...scope, OR: [
      ...(item.userId ? [{ userId: item.userId }] : []),
      ...(item.phone ? [{ phone: item.phone }] : []),
    ] }, take: 2 })
    if (aliases.length === 1 && (!item.userId || !aliases[0].userId || aliases[0].userId === item.userId))
      prior = aliases[0]
  }
  if (prior && (+prior.changedAt > item.at || (+prior.changedAt === item.at && (!prior.name || item.name)))) return
  const data = { phone: item.phone || prior?.phone || null, userId: item.userId || prior?.userId || null, name: item.name, changedAt: new Date(item.at), source }
  if (prior) {
    const result = await tx.whatsAppContact.updateMany({ where: { id: prior.id, changedAt: prior.changedAt, name: prior.name }, data })
    if (!result.count) throw new Error('contact_changed')
  } else await tx.whatsAppContact.create({ data: { ...keys, ...data } })
  if (!data.phone || !item.name || source === 'file') return
  const leads = await tx.lead.findMany({ where: { companyId: scope.companyId, phone: { in: phoneKeys(data.phone).all } } })
  const matches = matching(data.phone, leads)
  if (matches.length !== 1) return
  const candidate = await lookupName(tx, scope, matches[0].phone!)
  if (candidate) await applyName(tx, matches[0], candidate)
}

export async function startContactSync(db: Db, scope: Scope, request: () => Promise<{ request_id?: string }>) {
  const claimed = await db.whatsAppContactSync.createMany({ data: [{ ...scope, status: 'requesting' }], skipDuplicates: true })
  if (!claimed.count) return
  try {
    const result = await request()
    await db.whatsAppContactSync.updateMany({ where: scope, data: { requestId: result.request_id } })
    await db.whatsAppContactSync.updateMany({ where: { ...scope, status: 'requesting' }, data: { status: 'requested' } })
  } catch {
    await db.whatsAppContactSync.updateMany({ where: { ...scope, status: 'requesting' }, data: { status: 'failed' } })
  }
}
