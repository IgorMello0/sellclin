import { integrationHttpClient } from './integration-http.js'
import crypto from 'node:crypto'
import { claimEmailToken } from './session-security.js'
import { prisma } from '../prisma.js'
import type { Prisma } from '@prisma/client'

export const EMAIL_TOKEN_HOURS = 24
export const EMAIL_TOKEN_TYPES = {
  verification: 'email_verification',
  teamInvite: 'team_invite',
  passwordReset: 'password_reset',
  ownerFirstAccess: 'owner_first_access',
} as const

type EmailTokenType = typeof EMAIL_TOKEN_TYPES[keyof typeof EMAIL_TOKEN_TYPES]

function getPublicAppUrl() {
  return (
    process.env.PUBLIC_APP_URL ||
    process.env.APP_URL ||
    process.env.FRONTEND_URL ||
    'https://sellclin.com'
  ).replace(/\/$/, '')
}

function hashToken(token: string) {
  return crypto.createHash('sha256').update(token).digest('hex')
}

export function escapeEmailHtml(value: string) {
  return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!))
}

export async function sendOwnerFirstAccessEmail(params: { email: string; name: string; companyName: string; professionalId: number }) {
  const token = await prisma.$transaction(async tx => {
    // Serialize reissues for this owner so two concurrent requests cannot leave two usable links.
    const pending = await tx.professional.updateMany({ where: { id: params.professionalId, email: params.email, passwordHash: '', emailVerified: false }, data: { updatedAt: new Date() } })
    if (pending.count !== 1) throw new Error('Conta já ativada ou indisponível.')
    return createEmailToken({ email: params.email, type: EMAIL_TOKEN_TYPES.ownerFirstAccess, professionalId: params.professionalId }, tx)
  })
  const link = `${getPublicAppUrl()}/primeiro-acesso?token=${encodeURIComponent(token)}`
  await sendResendEmail(params.email, 'Crie sua senha e acesse a SellClin', `
    <div style="font-family:Arial,sans-serif;color:#0f172a;line-height:1.6">
      <h2>Bem-vindo à SellClin!</h2>
      <p>Olá, ${escapeEmailHtml(params.name)}. Preparamos o acesso à clínica <strong>${escapeEmailHtml(params.companyName)}</strong>.</p>
      <p>Seu e-mail de acesso: <strong>${escapeEmailHtml(params.email)}</strong></p>
      <p>Crie sua senha para ativar sua conta de proprietário.</p>
      <p><a href="${link}" style="display:inline-block;background:#f97316;color:white;padding:12px 18px;border-radius:10px;text-decoration:none;font-weight:bold">Criar senha e ativar acesso</a></p>
      <p>Este convite é pessoal, funciona uma única vez e expira em ${EMAIL_TOKEN_HOURS} horas. Se precisar, peça um novo envio à equipe SellClin.</p>
    </div>`)
}

export async function findOwnerFirstAccess(token: string, db: Pick<Prisma.TransactionClient, 'emailVerificationToken' | 'professional'> = prisma) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error('Convite inválido, expirado ou já utilizado. Solicite um novo envio à SellClin.')
  const record = await db.emailVerificationToken.findUnique({ where: { tokenHash: hashToken(token) } })
  if (!record || record.type !== EMAIL_TOKEN_TYPES.ownerFirstAccess || record.usedAt ||
    record.expiresAt <= new Date() || !record.professionalId) throw new Error('Convite inválido, expirado ou já utilizado. Solicite um novo envio à SellClin.')
  const owner = await db.professional.findUnique({ where: { id: record.professionalId },
    select: { id: true, email: true, name: true, passwordHash: true, emailVerified: true,
      company: { select: { name: true, ownerId: true, isActive: true } } } })
  if (!owner || owner.passwordHash || owner.emailVerified || owner.email !== record.email ||
    !owner.company?.isActive || owner.company.ownerId !== owner.id) throw new Error('Este convite não está disponível. Solicite ajuda à SellClin.')
  return owner
}

function addHours(date: Date, hours: number) {
  const next = new Date(date)
  next.setHours(next.getHours() + hours)
  return next
}

async function sendResendEmail(to: string, subject: string, html: string) {
  const apiKey = process.env.RESEND_API_KEY
  const from = process.env.EMAIL_FROM || 'SellClin <noreply@sellclin.com>'

  if (!apiKey) {
    if (process.env.NODE_ENV === 'production') throw new Error('Envio de e-mail não configurado')
    console.warn('RESEND_API_KEY nao configurada. O e-mail nao foi enviado.');
    return { success: true, mocked: true } // Bypass para não quebrar em desenvolvimento local
  }

  const response = await integrationHttpClient.fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from,
      to,
      subject,
      html,
    }),
  })

  const body = await response.json().catch(() => ({}))

  if (!response.ok) {
    const message = body?.message || body?.error || body?.name || 'Erro ao enviar e-mail pela Resend'
    if (/domain is not verified/i.test(message)) {
      throw new Error('Dominio do remetente nao verificado na Resend. Verifique o dominio sellclin.com e use EMAIL_FROM="SellClin <noreply@sellclin.com>".')
    }
    throw new Error(message)
  }
}

async function createEmailToken(params: {
  email: string
  type: EmailTokenType
  professionalId?: number | null
  userId?: number | null
}, db: Pick<Prisma.TransactionClient, 'emailVerificationToken'> = prisma) {
  const token = crypto.randomBytes(32).toString('base64url')
  const tokenHash = hashToken(token)
  const email = params.email.toLowerCase().trim()

  await db.emailVerificationToken.updateMany({
    where: {
      email,
      type: params.type,
      usedAt: null,
    },
    data: { usedAt: new Date() },
  })

  await db.emailVerificationToken.create({
    data: {
      email,
      tokenHash,
      type: params.type,
      professionalId: params.professionalId || null,
      userId: params.userId || null,
      expiresAt: addHours(new Date(), EMAIL_TOKEN_HOURS),
    },
  })

  return token
}

export async function sendVerificationEmail(params: {
  email: string
  name: string
  professionalId?: number | null
  userId?: number | null
}) {
  const token = await createEmailToken({
    email: params.email,
    type: EMAIL_TOKEN_TYPES.verification,
    professionalId: params.professionalId,
    userId: params.userId,
  })
  const link = `${getPublicAppUrl()}/verificar-email?token=${encodeURIComponent(token)}`

  await sendResendEmail(
    params.email,
    'Confirme seu e-mail no SellClin',
    `
      <div style="font-family: Arial, sans-serif; color: #0f172a; line-height: 1.5;">
        <h2>Confirme seu e-mail</h2>
        <p>Ola, ${params.name}. Clique no botao abaixo para ativar sua conta no SellClin.</p>
        <p><a href="${link}" style="display:inline-block;background:#f97316;color:white;text-decoration:none;padding:12px 18px;border-radius:10px;font-weight:700;">Verificar e-mail</a></p>
        <p style="color:#64748b;font-size:13px;">Este link expira em ${EMAIL_TOKEN_HOURS} horas.</p>
      </div>
    `
  )

  return { link }
}

export async function sendTeamInviteEmail(params: {
  email: string
  name: string
  companyName?: string | null
  userId: number
}) {
  const token = await createEmailToken({
    email: params.email,
    type: EMAIL_TOKEN_TYPES.teamInvite,
    userId: params.userId,
  })
  const link = `${getPublicAppUrl()}/aceitar-convite?token=${encodeURIComponent(token)}`

  await sendResendEmail(
    params.email,
    `Convite para acessar ${params.companyName || 'SellClin'}`,
    `
      <div style="font-family: Arial, sans-serif; color: #0f172a; line-height: 1.5;">
        <h2>Voce recebeu um convite</h2>
        <p>Ola, ${escapeEmailHtml(params.name)}. Voce foi convidado para acessar ${escapeEmailHtml(params.companyName || 'uma clinica')} no SellClin.</p>
        <p><a href="${link}" style="display:inline-block;background:#f97316;color:white;text-decoration:none;padding:12px 18px;border-radius:10px;font-weight:700;">Aceitar convite</a></p>
        <p style="color:#64748b;font-size:13px;">Este link expira em ${EMAIL_TOKEN_HOURS} horas.</p>
      </div>
    `
  )

  return { link }
}

export async function sendPasswordResetEmail(params: {
  email: string
  name: string
  professionalId?: number | null
  userId?: number | null
}) {
  const token = await createEmailToken({
    email: params.email,
    type: EMAIL_TOKEN_TYPES.passwordReset,
    professionalId: params.professionalId,
    userId: params.userId,
  })
  const link = `${getPublicAppUrl()}/redefinir-senha?token=${encodeURIComponent(token)}`

  await sendResendEmail(
    params.email,
    'Redefina sua senha no SellClin',
    `
      <div style="font-family: Arial, sans-serif; color: #0f172a; line-height: 1.5;">
        <h2>Redefinir senha</h2>
        <p>Ola, ${params.name}. Recebemos uma solicitacao para criar uma nova senha no SellClin.</p>
        <p><a href="${link}" style="display:inline-block;background:#f97316;color:white;text-decoration:none;padding:12px 18px;border-radius:10px;font-weight:700;">Criar nova senha</a></p>
        <p style="color:#64748b;font-size:13px;">Este link expira em ${EMAIL_TOKEN_HOURS} horas. Se voce nao solicitou, ignore este e-mail.</p>
      </div>
    `
  )

  return { link }
}

export async function consumeEmailToken(token: string, type: EmailTokenType, db: Pick<Prisma.TransactionClient, 'emailVerificationToken'> = prisma) {
  const tokenHash = hashToken(token)
  const record = await db.emailVerificationToken.findUnique({
    where: { tokenHash },
  })

  if (!record || record.type !== type || record.usedAt) {
    throw new Error('Link invalido ou ja utilizado.')
  }

  if (record.expiresAt.getTime() < Date.now()) {
    throw new Error('Link expirado. Solicite um novo envio.')
  }

  await claimEmailToken(record.id, type, (where, usedAt) =>
    db.emailVerificationToken.updateMany({ where, data: { usedAt } }),
  )

  return record
}
