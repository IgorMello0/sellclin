import { Router } from 'express'
import bcrypt from 'bcryptjs'
import { prisma } from '../prisma.js'
import { consumeEmailToken, EMAIL_TOKEN_TYPES, findOwnerFirstAccess } from '../services/email-verification.js'
import { isValidNewPassword, PASSWORD_POLICY_MESSAGE } from '../services/password-policy.js'
import { createErrorResponse, createSuccessResponse } from '../utils/response.js'

export const router = Router()
router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); res.setHeader('Referrer-Policy', 'no-referrer'); next() })
const invalid = 'Convite inválido, expirado ou já utilizado. Solicite um novo envio à SellClin.'
router.post('/inspect', async (req, res) => {
  try {
    const owner = await findOwnerFirstAccess(String(req.body?.token || ''))
    res.json(createSuccessResponse({ email: owner.email, name: owner.name, companyName: owner.company!.name }))
  } catch { res.status(400).json(createErrorResponse(invalid, 400)) }
})
router.post('/activate', async (req, res) => {
  if (!isValidNewPassword(req.body?.password)) return void res.status(400).json(createErrorResponse(PASSWORD_POLICY_MESSAGE, 400))
  const token = String(req.body?.token || '')
  try {
    // Validate before hashing; claim + account update remain in the same transaction.
    await findOwnerFirstAccess(token)
    const passwordHash = await bcrypt.hash(req.body.password, 10)
    await prisma.$transaction(async tx => {
      const owner = await findOwnerFirstAccess(token, tx)
      await consumeEmailToken(token, EMAIL_TOKEN_TYPES.ownerFirstAccess, tx)
      const update = await tx.professional.updateMany({ where: { id: owner.id, passwordHash: '', emailVerified: false },
        data: { passwordHash, emailVerified: true, emailVerifiedAt: new Date(), authProvider: 'local' } })
      if (update.count !== 1) throw new Error('already activated')
      // No outstanding invitation may overwrite this password later.
      await tx.emailVerificationToken.updateMany({ where: { professionalId: owner.id, usedAt: null,
        type: { in: [EMAIL_TOKEN_TYPES.ownerFirstAccess, EMAIL_TOKEN_TYPES.passwordReset] } }, data: { usedAt: new Date() } })
    })
    res.json(createSuccessResponse({ activated: true }))
  } catch { res.status(400).json(createErrorResponse(invalid, 400)) }
})
