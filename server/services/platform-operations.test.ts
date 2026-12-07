import assert from 'node:assert/strict'
import { test } from 'node:test'
import { prisma } from '../prisma.js'
import { accessInput, paymentInput, profileInput, recordPlatformPayment, setPlatformAccess } from './platform-operations.js'
function replace(t: any, target: any, key: string, value: any) {
  const original = target[key]; target[key] = value; t.after(() => { target[key] = original })
}
const input = () => paymentInput.parse({ requestId: '50df1466-3547-4ea7-bc51-49c786a82c66', amountCents: 29700,
  paidAt: new Date().toISOString(), method: 'pix', planCode: 'pro', billingCycle: 'monthly',
  accessEndsAt: new Date(Date.now() + 60 * 86400000).toISOString() })
test('payments validate integer cents, dates, methods and reject unrelated account permissions', () => {
  const valid = input()
  assert.equal(paymentInput.safeParse({ ...valid, amountCents: 0 }).success, false)
  assert.equal(paymentInput.safeParse({ ...valid, amountCents: 29.7 }).success, false)
  assert.equal(paymentInput.safeParse({ ...valid, paidAt: '2100-01-01T12:00:00Z' }).success, false)
  assert.equal(paymentInput.safeParse({ ...valid, role: 'admin' }).success, false)
  assert.equal(profileInput.safeParse({ contactName: null, contactEmail: '', contactPhone: null, priceCents: 0, implementation: 'scheduled', notes: null }).success, true)
  assert.equal(accessInput.safeParse({ active: false, reason: '' }).success, false)
})
test('a confirmed payment replay is idempotent; changed amounts or another clinic are refused', async t => {
  const valid = input(), record = { id: 1, companyId: 8, ...valid, paidAt: new Date(valid.paidAt), accessEndsAt: new Date(valid.accessEndsAt) }
  replace(t, prisma.platformPayment, 'findUnique', async () => record)
  replace(t, prisma, '$transaction', async () => { throw new Error('replays must not renew again') })
  assert.deepEqual(await recordPlatformPayment(8, valid, 1), { paymentId: 1, replayed: true })
  await assert.rejects(() => recordPlatformPayment(9, valid, 1), /outro pagamento/)
  await assert.rejects(() => recordPlatformPayment(8, { ...valid, amountCents: 29800 }, 1), /outro pagamento/)
})
test('payment locks the contract and atomically records the receipt, renewal and audit event', async t => {
  const valid = input(), events: string[] = []
  replace(t, prisma.platformPayment, 'findUnique', async () => null)
  const tx = {
    $queryRaw: async () => { events.push('lock') },
    platformPayment: { findUnique: async () => null, create: async ({ data }: any) => { events.push('receipt'); assert.equal(data.amountCents, 29700); return { id: 4 } } },
    companySubscription: { findUnique: async () => ({ accessSource: 'manual', manualAccessEndsAt: new Date(), planCode: 'start' }), update: async () => { events.push('renew') } },
    empresa: { update: async () => { events.push('plan') } }, platformContractEvent: { create: async ({ data }: any) => { events.push('history'); assert.equal(data.actorId, 1) } },
  }
  replace(t, prisma, '$transaction', async (fn: any) => { events.push('transaction'); return fn(tx) })
  assert.deepEqual(await recordPlatformPayment(8, valid, 1), { paymentId: 4, replayed: false })
  assert.deepEqual(events, ['transaction', 'lock', 'receipt', 'renew', 'plan', 'history'])
  tx.companySubscription.findUnique = async () => ({ accessSource: 'manual', manualAccessEndsAt: new Date(valid.accessEndsAt), planCode: 'pro' })
  events.length = 0
  await assert.rejects(() => recordPlatformPayment(8, valid, 1), /depois da validade atual/)
  assert.deepEqual(events, ['transaction', 'lock'])
})
test('reactivation preserves expiry and suspension does not allow internal operator lockout', async t => {
  let company = { id: 8, ownerId: 9, isActive: false }
  const old = process.env.SELLCLIN_PLATFORM_ADMIN_IDS
  process.env.SELLCLIN_PLATFORM_ADMIN_IDS = '9'
  t.after(() => { if (old === undefined) delete process.env.SELLCLIN_PLATFORM_ADMIN_IDS; else process.env.SELLCLIN_PLATFORM_ADMIN_IDS = old })
  let update: any
  replace(t, prisma, '$transaction', async (fn: any) => fn({
    $queryRaw: async () => [],
    empresa: { findUnique: async () => company, update: async ({ data }: any) => { update = data } },
    platformContractEvent: { create: async () => ({}) },
    companySubscription: { update: async () => { throw new Error('reactivation must not change expiry') } },
  }))
  await setPlatformAccess(8, { active: true, reason: 'Acesso regularizado' }, 1)
  assert.deepEqual(update, { isActive: true })
  company = { ...company, isActive: true }
  await assert.rejects(() => setPlatformAccess(8, { active: false, reason: 'Suspensão de teste' }, 1), /conta interna/)
})
