import type { RequestHandler } from 'express'
import jwt from 'jsonwebtoken'
import { prisma } from '../prisma.js'
import { getJwtSecret } from '../config/security.js'
import { isCurrentPasswordSession, passwordSessionStamp } from '../services/session-security.js'
import { createErrorResponse } from '../utils/response.js'

// Deployment-controlled IDs, never a clinic role or a client-controlled claim.
export function isPlatformAdmin(id: number) {
  return (process.env.SELLCLIN_PLATFORM_ADMIN_IDS || '').split(',')
    .some(value => /^[1-9]\d*$/.test(value.trim()) && Number(value.trim()) === id)
}

export function createPlatformSession(account: { id: number; passwordHash: string }) {
  return jwt.sign({ id: account.id, scope: 'sellclin-platform',
    passwordStamp: passwordSessionStamp(account.passwordHash, getJwtSecret()) }, getJwtSecret(), {
    algorithm: 'HS256', audience: 'sellclin-platform', issuer: 'sellclin', expiresIn: '2h',
  })
}

export const requirePlatformAdmin: RequestHandler = async (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store')
  const token = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : ''
  try {
    const payload = jwt.verify(token, getJwtSecret(), {
      algorithms: ['HS256'], audience: 'sellclin-platform', issuer: 'sellclin',
    })
    if (typeof payload === 'string' || payload.scope !== 'sellclin-platform' ||
      !Number.isSafeInteger(payload.id) || typeof payload.exp !== 'number') throw new Error('invalid')
    if (!isPlatformAdmin(payload.id)) return void res.status(403).json(createErrorResponse('Acesso exclusivo da equipe SellClin.', 403))
    const account = await prisma.professional.findUnique({ where: { id: payload.id },
      select: { id: true, passwordHash: true, emailVerified: true } })
    if (!account?.emailVerified || !isCurrentPasswordSession(payload.passwordStamp, account.passwordHash, getJwtSecret())) throw new Error('invalid')
    res.locals.platformAdminId = account.id
    next()
  } catch {
    res.status(401).json(createErrorResponse('Entre novamente na administração SellClin.', 401))
  }
}
