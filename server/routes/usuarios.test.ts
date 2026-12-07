// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest'
import { encryptCredential, readCredentialData } from '../services/integration-encryption'

const state = vi.hoisted(() => ({ db: {} as any, sendInvite: vi.fn() }))
vi.mock('../prisma.js', () => ({ prisma: state.db }))
vi.mock('../middleware/auth.js', () => ({
  auth: () => () => {}, requireCompanyOwner: () => () => {}, requireIdentity: () => () => {}, requirePermission: () => () => {},
}))
vi.mock('../bootstrap/defaults.js', () => ({ ensureCompanyDefaults: vi.fn() }))
vi.mock('../services/billing.js', () => ({ assertCanAddUserToCompany: vi.fn(), BillingLimitError: class extends Error {} }))
vi.mock('../services/email-verification.js', () => ({ sendTeamInviteEmail: state.sendInvite }))
import { router } from './usuarios'

const company = { id: 4, name: 'Clínica de teste', isActive: true }
const wrongKey = Buffer.alloc(32, 3)
const storedCompany = { ...company, metaToken: encryptCredential('secret', 'metaToken', Buffer.alloc(32, 2)) }
// Simulate the real query boundary: selecting a secret would attempt to decrypt
// it with the current key and fail, just as the production log shows.
function selectCompany(relation: any) {
  const selected = relation === true ? storedCompany : Object.fromEntries(
    Object.keys(relation.select).map(field => [field, (storedCompany as any)[field]]),
  )
  return readCredentialData(selected, wrongKey)
}
const user = { id: 20, companyId: 4, name: 'Pessoa de teste', email: 'test@example.com', passwordHash: '', isActive: true, emailVerified: false }
function returnedUser(include: any) {
  return { ...user, company: selectCompany(include.company), companyAccess: include.companyAccess
    ? [{ companyId: 4, company: selectCompany(include.companyAccess.include.company) }] : undefined }
}
beforeEach(() => {
  state.sendInvite.mockReset().mockResolvedValue({})
  Object.assign(state.db, {
    professional: { findUnique: vi.fn(async (args: any) => args.select.ownedCompanies
      ? { id: 1, ownedCompanies: [selectCompany(args.select.ownedCompanies)] }
      : { id: 1, companyId: 4 }) },
    usuario: {
      findUnique: vi.fn(async (args: any) => args.where.email ? null : returnedUser(args.include)),
      create: vi.fn(async (args: any) => returnedUser(args.include)),
    },
    role: { findUnique: vi.fn().mockResolvedValue({ id: 8, value: 'comercial' }) },
    userCompanyAccess: { create: vi.fn().mockResolvedValue({}) },
  })
})
async function call(path: string, body = {}, method = 'post', actor = { id: 1, type: 'profissional', companyId: 4 }) {
  const route = router.stack.find((layer: any) => layer.route?.path === path && layer.route.methods[method])!.route
  const res: any = { code: 200, status(code: number) { this.code = code; return this }, json(data: any) { this.body = data; return this } }
  await route.stack.at(-1).handle({ user: actor, params: { id: '20' }, body }, res)
  return res
}
it('creates and invites a collaborator even when an unrelated company credential cannot be decrypted', async () => {
  const res = await call('/', { name: user.name, email: user.email, companyIds: [4] })
  expect(res.code).toBe(201)
  expect(state.sendInvite).toHaveBeenCalledOnce()
  expect(res.body.data.company).toEqual(company)
  expect(res.body.data.passwordHash).toBeUndefined()
})
it('resends an existing pending invite without selecting company credentials', async () => {
  state.db.usuario.findUnique.mockImplementation(async (args: any) => returnedUser(args.include))
  const res = await call('/', { name: user.name, email: user.email })
  expect(res.code).toBe(200)
  expect(res.body.data.inviteResent).toBe(true)
  expect(state.sendInvite).toHaveBeenCalledOnce()
})
it('explicit resend also avoids unrelated encrypted credentials', async () => {
  const res = await call('/:id/resend-invite')
  expect(res.code).toBe(200)
  expect(res.body.data.sent).toBe(true)
  expect(state.sendInvite).toHaveBeenCalledOnce()
})

it('rejects lead transfer when the active clinic changed after preview', async () => {
  const res = await call('/:id/lead-transfer', { targetId: 30, expectedTotal: 2, expectedCompanyId: 5 })
  expect(res.code).toBe(409)
  expect(res.body.error.message).toContain('clínica ativa mudou')
  expect(state.db.usuario.findUnique).not.toHaveBeenCalled()
})

it('rejects malformed transfer requests before querying the database', async () => {
  const res = await call('/:id/lead-transfer', { targetId: '30', expectedTotal: 2, expectedCompanyId: 4 })
  expect(res.code).toBe(400)
  expect(state.db.usuario.findUnique).not.toHaveBeenCalled()
})

const delegate = { id: 9, type: 'usuario', companyId: 4 }

it('rejects clinic, role and permission overrides in delegated invitations', async () => {
  const basics = { name: 'Novo colaborador', email: 'member@example.com' }
  for (const extra of [{ companyId: 5 }, { roleId: 8 }, { permissions: [] }]) {
    expect((await call('/delegated', { ...basics, ...extra }, 'post', delegate)).code).toBe(400)
  }
  expect(state.sendInvite).not.toHaveBeenCalled()
})

it('invites into the authenticated clinic with a role that grants no permissions', async () => {
  state.db.empresa = { findFirst: vi.fn().mockResolvedValue({ ownerId: 1, name: company.name }) }
  state.db.$transaction = (fn: any) => fn(state.db)
  state.db.role.upsert = vi.fn().mockResolvedValue({ id: 13, permissions: [] })
  state.db.usuario.create.mockResolvedValue({ id: 20, name: 'Novo colaborador', email: 'member@example.com' })

  const res = await call('/delegated', { name: 'Novo colaborador', email: 'member@example.com' }, 'post', delegate)
  expect(res.code).toBe(201)
  expect(state.db.role.upsert).toHaveBeenCalledWith(expect.objectContaining({
    where: { companyId_value: { companyId: 4, value: 'convite_equipe' } },
  }))
  expect(state.db.usuario.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
    companyId: 4, roleId: 13, companyAccess: { create: { companyId: 4, roleId: 13 } },
  }) }))
  expect(state.sendInvite).toHaveBeenCalledOnce()

  state.db.role.upsert.mockResolvedValue({ id: 13, permissions: [{ id: 3 }] })
  expect((await call('/delegated', { name: 'Novo colaborador', email: 'other@example.com' }, 'post', delegate)).code).toBe(409)
  expect(state.db.usuario.create).toHaveBeenCalledOnce()
})

it('removes only the current clinic, with no access to foreign or privileged members', async () => {
  state.db.$transaction = (fn: any) => fn(state.db)
  state.db.$queryRaw = vi.fn()
  state.db.usuario.findFirst = vi.fn().mockResolvedValue(null)
  state.db.usuario.update = vi.fn()
  state.db.role.findFirst = vi.fn()
  state.db.userCompanyAccess.upsert = vi.fn()
  state.db.userCompanyPermission = { deleteMany: vi.fn() }
  const remove = () => call('/delegated/:id', {}, 'delete', delegate)

  expect((await remove()).code).toBe(404)
  expect(state.db.usuario.findFirst.mock.calls[0][0].where).toEqual({
    id: 20, OR: [{ companyId: 4, companyAccess: { none: {} } }, { companyAccess: { some: { companyId: 4, isActive: true } } }],
  })
  expect(state.db.userCompanyAccess.upsert).not.toHaveBeenCalled()

  state.db.usuario.findFirst.mockResolvedValue({
    companyId: 4, roleId: 8, companyAccess: [{ companyId: 4, roleId: 8, isActive: true }, { companyId: 5, roleId: 14, isActive: true }],
  })
  state.db.role.findFirst.mockResolvedValue({ isAdmin: true, permissions: [] })
  expect((await remove()).code).toBe(403)
  expect(state.db.userCompanyAccess.upsert).not.toHaveBeenCalled()
  state.db.role.findFirst.mockResolvedValue({ permissions: [] })
  expect((await remove()).code).toBe(200)
  expect(state.db.userCompanyAccess.upsert).toHaveBeenCalledWith(expect.objectContaining({
    where: { userId_companyId: { userId: 20, companyId: 4 } }, update: { isActive: false },
  }))
  expect(state.db.userCompanyPermission.deleteMany).toHaveBeenCalledWith({ where: { userId: 20, companyId: 4 } })
  expect(state.db.usuario.update).toHaveBeenCalledWith({ where: { id: 20 }, data: { companyId: 5, roleId: 14 } })
})
