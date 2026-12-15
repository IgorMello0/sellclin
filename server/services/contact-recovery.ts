import { createHmac } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { getJwtSecret } from '../config/security.js'
import { applyName, canName, directoryName, patientName, phoneKeys, usableName, type Scope } from './contact-identity.js'

type Db = Prisma.TransactionClient
type Row = { phone: string; name: string }
type Choice = Exclude<ReturnType<typeof directoryName>, null> & { phone: string }
export async function contactScope(db: Db, companyId: number): Promise<Scope | null> {
  if (!companyId) return null
  const connection = await db.whatsAppConnection.findFirst({
    where: { companyId, provider: 'meta', status: 'connected', company: { isActive: true, whatsappProvider: 'meta' } },
    select: { phoneNumberId: true, wabaId: true, company: { select: { metaWabaId: true, metaPhoneNumberId: true } } },
  })
  if (!connection?.phoneNumberId || !connection.wabaId || connection.company.metaWabaId !== connection.wabaId ||
      connection.company.metaPhoneNumberId !== connection.phoneNumberId) return null
  return { companyId, phoneNumberId: connection.phoneNumberId, wabaId: connection.wabaId }
}

export async function recoverContacts(db: Db, scope: Scope, rows: Row[], approval?: string) {
  const { companyId, wabaId, phoneNumberId } = scope
  const [leads, clients, contacts, events, sessions] = await Promise.all([
    db.lead.findMany({ where: { companyId, phone: { not: null } }, orderBy: { id: 'asc' },
      select: { id: true, phone: true, name: true, contactIdentity: true, updatedAt: true, companyId: true } }),
    db.client.findMany({ where: { companyId, phone: { not: null } }, select: { phone: true, name: true } }),
    db.whatsAppContact.findMany({ where: scope }),
    db.$queryRaw<{phone: string; name: string; at: Date}[]>
      `SELECT DISTINCT ON (payload->>'phone') payload->>'phone' AS phone, payload->>'name' AS name, created_at AS at
       FROM whatsapp_webhook_events WHERE company_id = ${companyId} AND provider='meta' AND event_type='message.received'
       AND payload->>'wabaId' = ${wabaId} AND payload->>'phoneNumberId' = ${phoneNumberId}
       AND payload->>'kind' = 'message' AND length(trim(payload->>'name')) > 0
       ORDER BY payload->>'phone', created_at DESC, id DESC`,
    db.botSession.findMany({ where: { companyId, conversation: { companyId, leadId: { not: null } },
      state: { path: ['collected','nome'], string_contains: '' } },
      select: { state: true, conversation: { select: { leadId: true, phone: true, mensagens: {
        orderBy: { id: 'desc' }, take: 30, select: { sender: true, content: true, createdAt: true },
      } } } } }),
  ])
  const byPhone = new Map<string, Choice[]>()
  const add = (c: Choice) => {
    if (!usableName(c.name) || !c.phone) return
    const key = phoneKeys(c.phone).digits
    const list = byPhone.get(key) || []
    list.push(c)
    byPhone.set(key, list)
  }
  for (const row of [...clients, ...leads]) {
    if (row.phone && (!('contactIdentity' in row) || !row.contactIdentity || (row.contactIdentity as any).source === 'manual'))
      add({ source: 'record', name: row.name, phone: row.phone, at: 0 })
  }
  for (const c of contacts) {
    const item = directoryName(scope,c)
    if (item && c.phone) add({ ...item, phone: c.phone })
  }
  for (const row of events) add({ ...row, source: 'profile', at: +row.at })
  const verified = new Map<number, Choice>()
  for (const session of sessions) {
    const { leadId, phone, mensagens } = session.conversation
    if (!phone || !leadId) continue
    for (const [i,m] of mensagens.entries()) {
      if (m.sender !== 'cliente') continue
      const prev = mensagens[i+1]
      const name = patientName((session.state as any)?.collected?.nome, m.content, prev && prev.sender !== 'cliente' ? prev.content : '')
      if (name) { verified.set(leadId, { source: 'patient', name, phone, at: +m.createdAt }); break }
    }
  }
  const files = new Map<string,Set<string>>()
  for (const row of rows) {
    const phone = phoneKeys(row.phone).digits
    const name = usableName(row.name)
    if (!name || !/^\d{10,15}$/.test(phone)) throw new Error('invalid_file')
    const names = files.get(phone) ?? new Set<string>()
    files.set(phone,names.add(name))
  }
  const inserts: Array<Scope & {phone:string; name:string; source:string; contactKey:string; changedAt:Date}> = []
  const occupied = new Set(contacts.map(c => c.contactKey))
  const conflicts = new Set<string>()
  let skipped = 0
  for (const [phone,names] of files) {
    const key = 'tel:' + phone
    if (names.size !== 1) { conflicts.add(phone); skipped++; continue }
    if (occupied.has(key) || byPhone.get(phone)?.some(c => c.source === 'directory')) { skipped++; continue }
    const name = [...names][0]
    inserts.push({ ...scope, phone, name, contactKey: key, changedAt: new Date(0), source: 'file' })
    add({ phone, name, source: 'directory', at: 0, key: JSON.stringify([wabaId,phoneNumberId,key]) })
  }
  const changes: {lead: typeof leads[number]; candidate: Choice}[] = []
  const ambiguous: string[] = []
  let total = 0
  const counts = new Map<string,number>()
  for (const l of leads) if (l.phone) {
    const key = phoneKeys(l.phone).digits
    counts.set(key, (counts.get(key) || 0) + 1)
  }
  for (const lead of leads) {
    if (!lead.phone || (lead.name.trim() && !/^contato whatsapp$/i.test(lead.name.trim())) || (lead.contactIdentity as any)?.source === 'manual') continue
    total++
    const { digits, all } = phoneKeys(lead.phone)
    const known = verified.get(lead.id)
    const exact = [...(byPhone.get(digits) || []), ...(known && phoneKeys(known.phone).digits === digits ? [known] : [])]
    const candidates = exact.length ? exact : all.slice(2).flatMap(k => byPhone.get(k) || [])
    if (conflicts.has(digits) || (!exact.length && all.some(k => conflicts.has(k)))) { ambiguous.push(lead.phone); continue }
    if ((counts.get(digits) || 0) > 1 || (!exact.length && all.slice(2).some(k => counts.has(k)))) { ambiguous.push(lead.phone); continue }
    if (!candidates.length) continue
    for (const source of ['record','directory','patient','profile']) {
      const options = candidates.filter(c => c.source === source)
      if (!options.length) continue
      if (new Set(options.map(o => o.name.toLowerCase())).size > 1) ambiguous.push(lead.phone)
      else if (canName(lead, options[0])) changes.push({ lead, candidate: options[0] })
      break
    }
  }
  const token = createHmac('sha256', getJwtSecret()).update(JSON.stringify([scope,changes,inserts,ambiguous])).digest('hex')
  const summary = { total, found: changes.length, ambiguous: ambiguous.length, review: ambiguous.slice(0,50),
    missing: total - changes.length - ambiguous.length, imported: inserts.length, skipped }
  if (!approval) return { ...summary, token }
  if (token !== approval) throw new Error('stale_preview')
  if (inserts.length) await db.whatsAppContact.createMany({ data: inserts })
  for (const { lead, candidate } of changes) {
    const { phone, ...identity } = candidate
    if (!await applyName(db,lead,identity)) throw new Error('stale_preview')
  }
  return summary
}
