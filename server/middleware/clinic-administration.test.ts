// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

const { db } = vi.hoisted(() => ({
  db: {
    module: { findUnique: vi.fn() },
    empresa: { findFirst: vi.fn() },
    userCompanyAccess: { findUnique: vi.fn() },
    usuario: { findUnique: vi.fn() },
    userCompanyPermission: { findUnique: vi.fn() },
  },
}))
vi.mock('../prisma.js', () => ({ prisma: db }))
vi.mock('../services/billing.js', () => ({ canCompanyAccessModule: vi.fn().mockResolvedValue({ hasAccess: true }) }))
import { requireClinicAdministration } from './clinic-administration.js'

beforeEach(() => {
  vi.resetAllMocks()
  db.module.findUnique.mockResolvedValue({ id: 8, isActive: true })
  db.usuario.findUnique.mockResolvedValue({ companyId: 4, role: null })
  const role = { isAdmin: true, permissions: [{ hasAccess: true, subPermissions: { gerenciarEquipe: true } }] }
  db.userCompanyAccess.findUnique.mockImplementation(async args =>
    args.where.userId_companyId.companyId === 4 ? { isActive: true, role } : null)
  db.userCompanyPermission.findUnique.mockResolvedValue(null)
})

async function authorize(permission: Parameters<typeof requireClinicAdministration>[0], user: any) {
  const { canCompanyAccessModule } = await import('../services/billing.js')
  vi.mocked(canCompanyAccessModule).mockResolvedValue({ hasAccess: true } as Awaited<ReturnType<typeof canCompanyAccessModule>>)
  return new Promise<number>((resolve, reject) => {
    let statusCode = 200
    const response = { status(code: number) { statusCode = code; return this }, json() { resolve(statusCode) } }
    requireClinicAdministration(permission)({ user } as Request, response as unknown as Response,
      error => error ? reject(error) : resolve(200))
  })
}

it('limits a team grant to its explicit function and the active clinic', async () => {
  const user = { id: 19, type: 'usuario', companyId: 4, role: 'admin' }
  expect(await authorize('gerenciarEquipe', user)).toBe(200)
  expect(await authorize('gerenciarServicos', user)).toBe(403)
  expect(await authorize('gerenciarCadencias', user)).toBe(403)
  expect(await authorize('gerenciarEquipe', { ...user, companyId: 5 })).toBe(403)
})

it('verifies ownership for professional identities', async () => {
  db.empresa.findFirst.mockImplementation(async args => args.where.id === 4 && args.where.ownerId === 9 ? { id: 4 } : null)
  const owner = { id: 9, type: 'profissional', companyId: 4 }
  expect(await authorize('gerenciarServicos', owner)).toBe(200)
  expect(await authorize('gerenciarServicos', { ...owner, companyId: 5 })).toBe(403)
})
