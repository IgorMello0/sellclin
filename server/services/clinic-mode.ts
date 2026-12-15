import type { Prisma } from '@prisma/client'

const role = { select: { isSpecialist: true, isSDR: true, name: true } } as const
const identity = { id: true, name: true } as const

export async function clinicRoster(db: Prisma.TransactionClient, companyId: number) {
  if (!Number.isSafeInteger(companyId) || companyId <= 0) throw new Error('Clínica ativa não encontrada.')
  const [clinic, professionals, members] = await Promise.all([
    db.empresa.findUnique({ where: { id: companyId }, select: { ownerId: true } }),
    db.professional.findMany({ where: { emailVerified: true,
      OR: [{ companyId }, { ownedCompanies: { some: { id: companyId } } }],
    }, select: identity, orderBy: { name: 'asc' } }),
    db.usuario.findMany({
      where: { isActive: true, emailVerified: true, OR: [
        { companyAccess: { some: { companyId, isActive: true } } },
        { companyId, companyAccess: { none: {} } },
      ] },
      select: { ...identity, companyId: true, role,
        companyAccess: { where: { companyId }, select: { role } } },
      orderBy: { name: 'asc' },
    }),
  ])
  const team = members.map(member => ({
    id: member.id, name: member.name,
    role: member.companyAccess[0]?.role ?? (member.companyId === companyId ? member.role : null),
  }))
  const specialists = team.filter(m => m.role?.isSpecialist || /médico|medico|doutor|especialista/i.test(m.role?.name ?? ''))
  const owner = professionals.find(p => p.id === clinic?.ownerId)
  return {
    individual: !!owner && professionals.length === 1 && !members.length,
    soleProvider: professionals.length === 1 && !specialists.length ? owner ?? null : null,
    professionals,
    specialists: specialists.map(({ id, name }) => ({ id, name })),
    sdrs: team.filter(m => m.role?.isSDR).map(({ id, name }) => ({ id, name })),
  }
}

export async function clinicMode(db: Prisma.TransactionClient, companyId: number) {
  const { individual, soleProvider } = await clinicRoster(db, companyId)
  return { individual, soleProvider }
}
