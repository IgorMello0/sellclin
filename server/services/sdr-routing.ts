export const routingModes = ['manual', 'automatic_equal', 'semi_automatic'] as const

type RoutingDatabase = {
  empresa: { findUnique(args: any): Promise<{ leadRoutingMode: string | null; leadRoutingWeights?: unknown } | null> }
  usuario: { findMany(args: any): Promise<Array<{ id: number; leadRoutingWeight: number | null }>> }
}

export const activeSdrWhere = (companyId: number) => ({
  isActive: true, emailVerified: true, OR: [
    { companyAccess: { some: { companyId, isActive: true, OR: [{ role: { isSDR: true } }, { roleId: null, user: { companyId, role: { isSDR: true } } }] } } },
    { companyId, role: { isSDR: true }, companyAccess: { none: {} } },
  ],
})

export const leadRoutingSelect = { leadRoutingMode: true, leadRoutingWeights: true } as const

export function effectiveSdrWeights(sdrs: { id: number; leadRoutingWeight: number | null }[], saved: unknown) {
  const configured = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved as Record<string, unknown> : null
  // Older records only had a global weight. Ignore the untouched default of 1 for everyone.
  const hasLegacyWeights = !configured && sdrs.some(sdr => sdr.leadRoutingWeight != null && sdr.leadRoutingWeight !== 1)
  return sdrs.map(sdr => {
    const value = configured ? configured[String(sdr.id)] : hasLegacyWeights ? sdr.leadRoutingWeight : null
    const weight = typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100 ? value : 0
    return { id: sdr.id, weight }
  })
}

// WhatsApp and leads created in the app use the same active clinic and distribution.
export async function chooseSdrForCompany(db: RoutingDatabase, companyId: number): Promise<number | null> {
  const company = await db.empresa.findUnique({ where: { id: companyId }, select: leadRoutingSelect })
  if (!company || company.leadRoutingMode === 'manual') return null
  const sdrs = await db.usuario.findMany({
    where: activeSdrWhere(companyId),
    select: { id: true, leadRoutingWeight: true },
  })
  if (!sdrs.length) return null
  if (company.leadRoutingMode === 'automatic_equal') {
    return sdrs[Math.floor(Math.random() * sdrs.length)].id
  }
  if (company.leadRoutingMode === 'semi_automatic') {
    const weights = effectiveSdrWeights(sdrs, company.leadRoutingWeights)
    const range = company.leadRoutingWeights ? 100 : weights.reduce((sum, sdr) => sum + sdr.weight, 0)
    let draw = Math.random() * range
    for (const sdr of weights) {
      if (draw < sdr.weight) return sdr.id
      draw -= sdr.weight
    }
  }
  return null
}
