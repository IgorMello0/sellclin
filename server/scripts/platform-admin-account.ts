import 'dotenv/config'
import { prisma } from '../prisma.js'

// Read-only lookup. Authorization remains a deployment setting, never a clinic permission.
const email = (process.argv[2] || '').trim().toLowerCase()
try {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Informe o e-mail da conta interna como argumento.')
  const account = await prisma.professional.findUnique({ where: { email }, select: { id: true, email: true, emailVerified: true } })
  if (!account?.emailVerified) throw new Error('A conta profissional não foi encontrada ou o e-mail ainda não foi verificado.')
  console.log(JSON.stringify({ professionalId: account.id, email: account.email, setting: `SELLCLIN_PLATFORM_ADMIN_IDS=${account.id}` }))
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Não foi possível identificar a conta interna.')
  process.exitCode = 1
} finally { await prisma.$disconnect() }
