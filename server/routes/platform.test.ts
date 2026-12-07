import assert from 'node:assert/strict'
import { test } from 'node:test'
import express from 'express'
import jwt from 'jsonwebtoken'
import bcrypt from 'bcryptjs'
import { prisma } from '../prisma.js'
import { router as platform } from './platform.js'
import { router as firstAccess } from './first-access.js'
import { routePolicy } from '../middleware/route-policy.js'
import { auth } from '../middleware/auth.js'
import { createPlatformSession } from '../middleware/platform-admin.js'
import { passwordSessionStamp } from '../services/session-security.js'
import { getJwtSecret } from '../config/security.js'
import { findOwnerFirstAccess, escapeEmailHtml } from '../services/email-verification.js'
import { createManualClinic, manualClinicInput, renewManualClinic } from '../services/platform-clinics.js'

function replace(t: any, target: any, key: string, value: any) {
  const original = target[key]; target[key] = value; t.after(() => { target[key] = original })
}
async function fixture(t: any) {
  const app = express(); app.use(express.json()); app.use(routePolicy)
  app.use('/api/platform', platform); app.use('/api/first-access', firstAccess)
  app.get('/api/health', auth(), (_req, res) => res.json({ allowed: true }))
  const server = app.listen(0, '127.0.0.1')
  await new Promise<void>(resolve => server.once('listening', resolve))
  const address = server.address(); assert.ok(address && typeof address !== 'string')
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())) })
  return async (path: string, token?: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') => {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
      method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: response.status, body: await response.json() as any }
  }
}
function allow(t: any, value = '7') {
  const old = process.env.SELLCLIN_PLATFORM_ADMIN_IDS
  process.env.SELLCLIN_PLATFORM_ADMIN_IDS = value
  t.after(() => { if (old === undefined) delete process.env.SELLCLIN_PLATFORM_ADMIN_IDS; else process.env.SELLCLIN_PLATFORM_ADMIN_IDS = old })
}
test('clinic owners/admin roles cannot enter the platform, and a platform session cannot enter a clinic', async t => {
  allow(t)
  const hash = await bcrypt.hash('Working-password', 4)
  replace(t, prisma.professional, 'findUnique', async () => ({ id: 7, emailVerified: true, passwordHash: hash }))
  const call = await fixture(t)
  for (const type of ['profissional', 'usuario']) {
    const clinic = jwt.sign({ id: 7, type, role: 'administrador', isAdmin: true, passwordStamp: passwordSessionStamp(hash, getJwtSecret()) }, getJwtSecret(), { expiresIn: '1h' })
    for (const path of ['/api/platform/me', '/api/platform/clinics']) assert.equal((await call(path, clinic)).status, 401)
    assert.equal((await call('/api/platform/clinics/1/subscription', clinic, {}, 'PATCH')).status, 401)
  }
  const session = createPlatformSession({ id: 7, passwordHash: hash })
  assert.equal((await call('/api/platform/me', session)).status, 200)
  assert.equal((await call('/api/health', session)).status, 401)
  assert.equal((await call('/api/platform/unregistered', session)).status, 404)
  assert.equal((await call('/api/platform/clinics')).status, 401)
})
test('platform sessions stop working after allowlist revocation or password change', async t => {
  allow(t)
  const account = { id: 7, emailVerified: true, passwordHash: 'original' }
  replace(t, prisma.professional, 'findUnique', async () => account)
  const session = createPlatformSession(account), call = await fixture(t)
  assert.equal((await call('/api/platform/me', session)).status, 200)
  process.env.SELLCLIN_PLATFORM_ADMIN_IDS = ''
  assert.equal((await call('/api/platform/me', session)).status, 403)
  process.env.SELLCLIN_PLATFORM_ADMIN_IDS = '7'; account.passwordHash = 'changed'
  assert.equal((await call('/api/platform/me', session)).status, 401)
})
test('platform login uses an explicit server allowlist and never grants access from a clinic role', async t => {
  allow(t, '')
  const hash = await bcrypt.hash('Working-password', 4)
  replace(t, prisma.professional, 'findUnique', async () => ({ id: 7, emailVerified: true, passwordHash: hash }))
  const call = await fixture(t), body = { email: 'staff@example.invalid', password: 'Working-password' }
  assert.equal((await call('/api/platform/login', undefined, body)).status, 401)
  process.env.SELLCLIN_PLATFORM_ADMIN_IDS = '7'
  const result = await call('/api/platform/login', undefined, body)
  assert.equal(result.status, 200); assert.ok(result.body.data.token)
  assert.equal((await call('/api/platform/login', undefined, { ...body, password: 'wrong' })).status, 401)
})
test('first access rejects expired, wrong-purpose, used and already activated invitations', async t => {
  let record: any = { id: 1, professionalId: 9, email: 'owner@example.invalid', type: 'owner_first_access', usedAt: null, expiresAt: new Date(Date.now() + 60_000) }
  let owner: any = { id: 9, name: 'Owner', email: record.email, passwordHash: '', emailVerified: false, company: { name: 'Clinic', ownerId: 9, isActive: true } }
  replace(t, prisma.emailVerificationToken, 'findUnique', async () => record)
  replace(t, prisma.professional, 'findUnique', async () => owner)
  const token = 'a'.repeat(43), call = await fixture(t)
  const valid = await call('/api/first-access/inspect', undefined, { token })
  assert.equal(valid.status, 200); assert.equal(valid.body.data.email, owner.email)
  assert.equal('passwordHash' in valid.body.data, false)
  const initial = { ...record }
  for (const change of [{ usedAt: new Date() }, { type: 'password_reset' }, { expiresAt: new Date(0) }]) {
    record = { ...initial, ...change }; assert.equal((await call('/api/first-access/inspect', undefined, { token })).status, 400)
  }
  record = initial; owner = { ...owner, passwordHash: 'already-set' }
  await assert.rejects(() => findOwnerFirstAccess(token))
  assert.equal((await call('/api/first-access/activate', undefined, { token, password: {} })).status, 400)
})
test('activation atomically claims the invitation, hashes the password and cannot be replayed', async t => {
  const record = { id: 1, professionalId: 9, email: 'owner@example.invalid', type: 'owner_first_access', usedAt: null as Date | null, expiresAt: new Date(Date.now() + 60_000) }
  const owner = { id: 9, name: 'Owner', email: record.email, passwordHash: '', emailVerified: false, company: { name: 'Clinic', ownerId: 9, isActive: true } }
  const events: string[] = []
  const tx = {
    professional: { findUnique: async () => owner, updateMany: async ({ data }: any) => { assert.equal(await bcrypt.compare('New-secret', data.passwordHash), true); events.push('password'); owner.passwordHash = data.passwordHash; return { count: 1 } } },
    emailVerificationToken: { findUnique: async () => record, updateMany: async ({ where }: any) => { if (where.id) { events.push('claim'); record.usedAt = new Date() } else events.push('invalidate'); return { count: 1 } } },
  }
  replace(t, prisma.professional, 'findUnique', tx.professional.findUnique)
  replace(t, prisma.emailVerificationToken, 'findUnique', tx.emailVerificationToken.findUnique)
  replace(t, prisma, '$transaction', async (fn: any) => { events.push('transaction'); return fn(tx) })
  const call = await fixture(t), body = { token: 'a'.repeat(43), password: 'New-secret', email: 'attacker@example.invalid' }
  assert.equal((await call('/api/first-access/activate', undefined, body)).status, 200)
  assert.deepEqual(events, ['transaction', 'claim', 'password', 'invalidate'])
  assert.equal(owner.email, 'owner@example.invalid')
  assert.equal((await call('/api/first-access/activate', undefined, body)).status, 400)
})
test('manual provisioning refuses duplicate emails and validates plans and future validity', async t => {
  const input = { companyName: 'Clinic', ownerName: 'Owner', email: 'owner@example.invalid', planCode: 'pro', billingCycle: 'monthly', accessEndsAt: new Date(Date.now() + 86400000).toISOString() }
  assert.equal(manualClinicInput.safeParse(input).success, true)
  assert.equal(manualClinicInput.safeParse({ ...input, planCode: 'unlimited' }).success, false)
  assert.equal(manualClinicInput.safeParse({ ...input, accessEndsAt: '2000-01-01T00:00:00Z' }).success, false)
  assert.equal(manualClinicInput.safeParse({ ...input, isAdmin: true }).success, false)
  let created = false
  replace(t, prisma, '$transaction', async (fn: any) => fn({
    professional: { findUnique: async () => ({ id: 12 }) }, usuario: { findUnique: async () => null }, pendingSignup: { findUnique: async () => null },
    empresa: { create: async () => { created = true } },
  }))
  await assert.rejects(() => createManualClinic(manualClinicInput.parse(input), 7), /já possui conta/)
  assert.equal(created, false)
})
test('manual renewal refuses automatic subscriptions without altering them', async t => {
  let updated = false
  replace(t, prisma, '$transaction', async (fn: any) => fn({ $queryRaw: async () => [], companySubscription: {
    findUnique: async () => ({ accessSource: 'abacatepay', abacateSubscriptionId: 'automatic' }), update: async () => { updated = true },
  } }))
  await assert.rejects(() => renewManualClinic(1, { planCode: 'pro', billingCycle: 'monthly', accessEndsAt: new Date(Date.now() + 86400000).toISOString() }, 7), /não é manual/)
  assert.equal(updated, false)
  assert.equal(escapeEmailHtml('<a>&"'), '&lt;a&gt;&amp;&quot;')
})

test('clinic provisioning applies the selected manual plan and preserves it if email delivery fails', async t => {
  const oldEnv = process.env.NODE_ENV, oldKey = process.env.RESEND_API_KEY
  process.env.NODE_ENV = 'production'; delete process.env.RESEND_API_KEY
  t.after(() => {
    if (oldEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = oldEnv
    if (oldKey === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = oldKey
  })
  let subscription: any = null, owner: any = null, roleCount = 0
  const audits: any[] = [], tokens: any[] = []
  const tx = {
    professional: { findUnique: async () => null, create: async ({ data }: any) => (owner = { id: 9, ...data }), updateMany: async () => ({ count: 1 }) },
    usuario: { findUnique: async () => null, findMany: async () => [], updateMany: async () => ({ count: 0 }) },
    pendingSignup: { findUnique: async () => null },
    empresa: { create: async () => ({ id: 101, name: 'New Clinic' }), update: async () => ({ id: 101 }) },
    companySubscription: {
      findUnique: async () => subscription, create: async ({ data }: any) => (subscription = { id: 5, ...data }),
      update: async ({ data }: any) => (subscription = { ...subscription, ...data }),
    },
    plan: { upsert: async () => ({}) }, module: { upsert: async () => ({}), findMany: async () => [] },
    planModule: { upsert: async () => ({}) },
    role: { upsert: async () => { roleCount++; return { id: roleCount } }, findUnique: async () => ({ id: 1 }) },
    userCompanyAccess: { findMany: async () => [] },
    auditLog: { create: async ({ data }: any) => { audits.push(data); return data } },
    platformContractEvent: { create: async () => ({}) },
    emailVerificationToken: { updateMany: async () => ({ count: 1 }), create: async ({ data }: any) => { tokens.push(data); return data } },
  }
  replace(t, prisma, '$transaction', async (fn: any) => fn(tx))
  replace(t, prisma.empresa, 'findUnique', async () => ({ id: 101, name: 'New Clinic', isActive: true, owner: { ...owner, companyId: 101 } }))
  replace(t, prisma.auditLog, 'create', tx.auditLog.create)
  const input = manualClinicInput.parse({ companyName: 'New Clinic', ownerName: 'Owner', email: 'new@example.invalid', planCode: 'enterprise', billingCycle: 'yearly', accessEndsAt: new Date(Date.now() + 86400000).toISOString() })
  const result = await createManualClinic(input, 7)
  assert.deepEqual(result, { id: 101, email: input.email, emailSent: false })
  assert.equal(subscription.planCode, 'enterprise'); assert.equal(subscription.accessSource, 'manual'); assert.equal(subscription.status, 'active')
  assert.equal(subscription.manualAccessEndsAt.toISOString(), input.accessEndsAt)
  assert.equal(owner.passwordHash, ''); assert.equal(owner.emailVerified, false)
  assert.equal(roleCount, 5); assert.equal(audits[0].userId, 7)
  assert.equal(tokens[0].type, 'owner_first_access'); assert.equal('token' in tokens[0], false)
  assert.match(tokens[0].tokenHash, /^[a-f0-9]{64}$/)
})
