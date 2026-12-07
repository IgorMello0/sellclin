import { isValidNewPassword, PASSWORD_POLICY_MESSAGE } from '../services/password-policy.js'
import { Router } from 'express'
import { prisma } from '../prisma.js'
import { auth, requireCompanyOwner, requireIdentity } from '../middleware/auth.js'
import { createErrorResponse, createSuccessResponse, parsePagination } from '../utils/response.js'
import bcrypt from 'bcryptjs'
import { matchesLoginPassword } from '../services/password-policy.js'
import jwt from 'jsonwebtoken'
import { ensureCompanyDefaults } from '../bootstrap/defaults.js'
import { assertCanAddUserToCompany, BillingLimitError } from '../services/billing.js'
import { EMAIL_TOKEN_TYPES, sendTeamInviteEmail } from '../services/email-verification.js'
import { getJwtSecret } from '../config/security.js'
import { passwordSessionStamp } from '../services/session-security.js'
import { leadTransferPreview, transferMemberLeads, LeadTransferError } from '../services/lead-transfer.js'
import { requireClinicAdministration } from '../middleware/clinic-administration.js'
import { z } from 'zod'

export const router = Router()

// Team operations must not read/decrypt unrelated integration credentials.
const teamCompanySelect = { id: true, name: true, isActive: true } as const
const delegatedInvite = z.object({ name: z.string().trim().min(1).max(120), email: z.string().trim().email().max(254) }).strict()

function withoutSensitiveUserFields<T extends Record<string, any>>(user: T) {
  const { passwordHash: _passwordHash, ...safeUser } = user

  const safeCompany = (company: any) => company
    ? { id: company.id, name: company.name, isActive: company.isActive }
    : company

  return {
    ...safeUser,
    company: safeCompany(safeUser.company),
    companyAccess: Array.isArray(safeUser.companyAccess)
      ? safeUser.companyAccess.map((access: any) => ({
          ...access,
          company: safeCompany(access.company),
        }))
      : safeUser.companyAccess,
  }
}

async function getOwnedCompanyIds(professionalId: number) {
  const professional = await prisma.professional.findUnique({
    where: { id: professionalId },
    select: {
      id: true,
      ownedCompanies: { where: { isActive: true }, select: { id: true } },
    },
  })

  if (!professional) {
    return null
  }

  const ownedCompanyIds = professional.ownedCompanies.map((company) => company.id)
  return { professional, ownedCompanyIds }
}

router.post('/login', async (req, res) => {
  const { email, password } = req.body || {}
  const emailAddress = typeof email === 'string' ? email.trim().toLowerCase() : ''
  if (!emailAddress || typeof password !== 'string' || !password) {
    return res.status(400).json(createErrorResponse('Email e senha sao obrigatorios', 400))
  }
  const user = await prisma.usuario.findUnique({ 
    where: { email: emailAddress },
    include: {
      company: { where: { isActive: true }, select: { id: true, name: true } },
      role: true,
      companyAccess: {
        where: { isActive: true, company: { isActive: true } },
        include: {
          company: { select: { id: true, name: true } },
          role: true,
        },
      },
    }
  })
  if (!await matchesLoginPassword(password, user?.passwordHash)) {
    return res.status(401).json(createErrorResponse('E-mail ou senha incorretos.', 401, { reason: 'invalid_credentials' }))
  }
  if (!user.emailVerified) {
    return res.status(403).json(createErrorResponse('Confirme seu e-mail ou aceite o convite recebido antes de acessar.', 403, { reason: 'email_unverified' }))
  }
  if (!user.isActive) {
    return res.status(403).json(createErrorResponse('Sua conta está desativada. Fale com o administrador da clínica para recuperar o acesso.', 403, { reason: 'account_disabled' }))
  }

  
  const availableCompanies = user.companyAccess.length > 0
    ? user.companyAccess.map(ca => ({ id: ca.company.id, name: ca.company.name, role: ca.role?.name }))
    : (user.company ? [{ id: user.company.id, name: user.company.name, role: user.role?.name }] : [])

  const allowedCompanies = availableCompanies.map(c => c.id)

  const token = jwt.sign({ 
    id: user.id, 
    role: user.role?.value || user.role?.name, 
    companyId: user.companyId, 
    type: 'usuario',
      passwordStamp: passwordSessionStamp(user.passwordHash, getJwtSecret()),
    allowedCompanies 
  }, getJwtSecret(), { expiresIn: '12h' })

  // Retornar dados do usuário no mesmo formato que profissional
  res.json(createSuccessResponse({ 
    token,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      roleId: user.roleId,
      role: user.role?.name, // Nome do cargo para o frontend
      phone: '',
      onboardingCompleted: user.onboardingCompleted,
      companyId: user.companyId,
      companyName: user.company?.name,
      companies: availableCompanies
    }
  }))
})

// Completar o Onboarding para Usuário
router.post('/onboarding/complete', auth(), requireIdentity('usuario'), async (req, res) => {
  try {
    await prisma.usuario.update({
      where: { id: req.user!.id },
      data: { onboardingCompleted: true }
    });
    res.json(createSuccessResponse({ success: true }));
  } catch (error) {
    console.error('[Onboarding Usuario] Erro ao concluir:', error);
    res.status(500).json(createErrorResponse('Erro ao concluir onboarding', 500));
  }
})

router.get('/', auth(), async (req, res) => {
  try {
    // Lista a equipe da clinica ativa ou, quando solicitado pelo dono, de suas clinicas ativas.
    let ownedCompanyIds: number[] = []

    if (req.user?.type !== 'profissional' && req.user?.type !== 'usuario') {
      return res.status(403).json(createErrorResponse('Tipo de usuario sem acesso a equipe', 403))
    }

    if (req.user?.type === 'usuario') {
      if (!req.user.companyId) {
        return res.status(400).json(createErrorResponse('Clinica nao definida', 400))
      }

      ownedCompanyIds = [req.user.companyId]
    } else {
      // Buscar profissional com as empresas que ele controla ou que estao no token.
      ownedCompanyIds = Array.from(new Set([
        ...(req.user.companyId ? [req.user.companyId] : []),
        ...(req.user.allowedCompanies || []),
      ].filter(Boolean) as number[]))

      // Se o frontend enviou X-Company-Id, filtrar apenas por essa clínica
      const requestedCompanyId = req.headers['x-company-id'] ? Number(req.headers['x-company-id']) : null;
      const allCompanies = req.query.allCompanies === 'true';

      if (!allCompanies) {
        if (requestedCompanyId && ownedCompanyIds.includes(requestedCompanyId)) {
          ownedCompanyIds = [requestedCompanyId];
        } else if (req.user.companyId && ownedCompanyIds.includes(req.user.companyId)) {
          // Se companyId do token foi sobrescrito pelo middleware (via X-Company-Id), usar ele
          ownedCompanyIds = [req.user.companyId];
        }
      }
    }

    if (ownedCompanyIds.length === 0) {
      return res.status(400).json(createErrorResponse('Empresa não encontrada', 400))
    }
    const { skip, take, page, pageSize } = parsePagination(req.query)
    
    // Buscar usuários que pertencem diretamente OU que têm acesso via tabela ponte
    const where = {
      OR: [
        { companyAccess: { some: { companyId: { in: ownedCompanyIds }, isActive: true } } },
        {
          companyId: { in: ownedCompanyIds },
          companyAccess: { none: {} },
        },
      ]
    }
    
    const [items, total] = await Promise.all([
      prisma.usuario.findMany({ 
        where,
        skip, 
        take, 
        orderBy: { id: 'desc' }, 
        include: {
          company: { select: { id: true, name: true } },
          role: true,
          companyAccess: {
            where: { companyId: { in: ownedCompanyIds }, isActive: true },
            include: {
              company: { select: { id: true, name: true } },
              role: true,
            },
          },
        }
      }),
      prisma.usuario.count({ where })
    ])
    
    const visibleUsers = items.map(user => ({
      ...withoutSensitiveUserFields(user),
      company: user.companyId && ownedCompanyIds.includes(user.companyId) ? user.company : null,
      role: user.role && ownedCompanyIds.includes(user.role.companyId) ? user.role : null,
    }))
    res.json(createSuccessResponse(visibleUsers, { page, pageSize, total }))
  } catch (error: any) {
    console.error('[Usuarios] Erro ao buscar usuários:', error)
    res.status(500).json(createErrorResponse(error.message || 'Erro ao buscar usuários', 500))
  }
})

router.post('/', auth(), requireCompanyOwner(), async (req, res) => {
  try {
    const professional = await prisma.professional.findUnique({
      where: { id: req.user.id },
      select: { id: true, name: true, companyId: true }
    })

    if (!professional || !professional.companyId) {
      return res.status(400).json(createErrorResponse('Profissional não possui empresa associada', 400))
    }
    
    const companyId = req.user.companyId!

    const { name, email, role, isActive, companyIds } = req.body
    const emailAddress = String(email || '').toLowerCase().trim()
    
    // Validações
    if (!name || !emailAddress) {
      return res.status(400).json(createErrorResponse('Nome e email sao obrigatorios', 400))
    }

    const ownership = await getOwnedCompanyIds(req.user.id)
    if (!ownership) {
      return res.status(400).json(createErrorResponse('Profissional nao possui empresa associada', 400))
    }

    // Verificar se email já existe
    const existingUser = await prisma.usuario.findUnique({
      where: { email: emailAddress },
      include: {
        company: { select: teamCompanySelect },
        role: true,
        companyAccess: { include: { company: { select: teamCompanySelect }, role: true } },
      },
    })
    if (existingUser) {
      const existingCompanyIds = Array.from(new Set([
        ...(existingUser.companyId ? [existingUser.companyId] : []),
        ...existingUser.companyAccess.map((access) => access.companyId),
      ]))
      const hasSharedCompany = existingCompanyIds.some((existingCompanyId) => ownership.ownedCompanyIds.includes(existingCompanyId))

      if (hasSharedCompany && (!existingUser.isActive || !existingUser.emailVerified)) {
        const inviteCompanyName = existingUser.company?.name || existingUser.companyAccess[0]?.company?.name
        await sendTeamInviteEmail({
          email: existingUser.email,
          name: existingUser.name,
          companyName: inviteCompanyName,
          userId: existingUser.id,
        })
        return res.json(createSuccessResponse({ ...withoutSensitiveUserFields(existingUser), inviteResent: true }))
      }

      if (hasSharedCompany) {
        return res.status(400).json(createErrorResponse('Este e-mail ja pertence a um funcionario ativo da equipe', 400))
      }

      return res.status(400).json(createErrorResponse('Email ja cadastrado', 400))
    }

    const targetCompanyIds = Array.isArray(companyIds) && companyIds.length > 0
      ? Array.from(new Set(companyIds.map((id: any) => Number(id)).filter(Boolean)))
      : [companyId]

    if (targetCompanyIds.some((targetCompanyId) => !ownership.ownedCompanyIds.includes(targetCompanyId))) {
      return res.status(403).json(createErrorResponse('Uma das clinicas selecionadas nao pertence a sua conta', 403))
    }
    const primaryCompanyId = targetCompanyIds.includes(companyId) ? companyId : targetCompanyIds[0]

    for (const targetCompanyId of targetCompanyIds) {
      try {
        await assertCanAddUserToCompany(professional.id, targetCompanyId)
      } catch (error: any) {
        if (error instanceof BillingLimitError) {
          return res.status(error.status).json(createErrorResponse(error.message, error.status, {
            limitType: error.limitType,
            addonCode: error.addonCode,
            used: error.used,
            limit: error.limit,
            targetCompanyId,
          }))
        }
        throw error
      }
    }

    await ensureCompanyDefaults(prisma, primaryCompanyId, professional.id)
    const requestedRole = req.body.roleId
      ? await prisma.role.findFirst({ where: { id: Number(req.body.roleId), companyId: primaryCompanyId } })
      : null
    if (req.body.roleId && !requestedRole) {
      return res.status(400).json(createErrorResponse('Cargo invalido para a clinica principal', 400))
    }
    const defaultRole = await prisma.role.findUnique({
      where: {
        companyId_value: {
          companyId: primaryCompanyId,
          value: 'comercial',
        },
      },
    })
    const roleId = requestedRole?.id || defaultRole?.id || null
    const roleValue = requestedRole?.value || defaultRole?.value || 'comercial'

      const created = await prisma.usuario.create({ 
      data: { 
        companyId: primaryCompanyId,
        name, 
        email: emailAddress,
        passwordHash: '',
        roleId, 
        isActive: req.body.isActive !== undefined ? Boolean(req.body.isActive) : true,
        emailVerified: false,
        emailVerifiedAt: null,
        leadRoutingWeight: req.body.leadRoutingWeight !== undefined ? Number(req.body.leadRoutingWeight) : 1
      },
      include: { company: { select: teamCompanySelect }, role: true }
    })
    
    for (const cId of targetCompanyIds) {
      await ensureCompanyDefaults(prisma, cId, professional.id)
      const companyRole = await prisma.role.findUnique({
        where: { companyId_value: { companyId: cId, value: roleValue } },
      })
      await prisma.userCompanyAccess.create({
        data: {
          userId: created.id,
          companyId: cId,
          roleId: companyRole?.id || null,
          isActive: true
        }
      })
    }
    
    try {
      await sendTeamInviteEmail({
        email: created.email,
        name: created.name,
        companyName: created.company?.name,
        userId: created.id,
      })
    } catch (emailError) {
      await prisma.usuario.delete({ where: { id: created.id } }).catch((cleanupError) => {
        console.error('[Usuarios] Falha ao limpar usuario apos erro de convite:', cleanupError)
      })
      throw emailError
    }

    const createdWithAccess = await prisma.usuario.findUnique({
      where: { id: created.id },
      include: { company: { select: teamCompanySelect }, role: true, companyAccess: { include: { company: { select: teamCompanySelect }, role: true } } },
    })
    res.status(201).json(createSuccessResponse(withoutSensitiveUserFields(createdWithAccess || created)))
  } catch (error: any) {
    console.error('[Usuarios] Erro ao criar usuário:', error)
    console.error('[Usuarios] Stack:', error.stack)
    res.status(500).json(createErrorResponse(error.message || 'Erro ao criar usuário', 500))
  }
})

router.post('/:id/resend-invite', auth(), requireCompanyOwner(), async (req, res) => {
  try {
    const id = Number(req.params.id)

    if (req.user?.type !== 'profissional') {
      return res.status(403).json(createErrorResponse('Somente o profissional pode reenviar convites da equipe', 403))
    }

    const ownership = await getOwnedCompanyIds(req.user.id)
    if (!ownership) {
      return res.status(400).json(createErrorResponse('Profissional nao possui empresa associada', 400))
    }

    const usuario = await prisma.usuario.findUnique({
      where: { id },
      include: {
        company: { select: teamCompanySelect },
        companyAccess: { include: { company: { select: teamCompanySelect } } },
      },
    })

    if (!usuario) {
      return res.status(404).json(createErrorResponse('Usuario nao encontrado', 404))
    }

    const userCompanyIds = Array.from(new Set([
      ...(usuario.companyId ? [usuario.companyId] : []),
      ...usuario.companyAccess.map((access) => access.companyId),
    ]))
    const hasSharedCompany = userCompanyIds.some((companyId) => ownership.ownedCompanyIds.includes(companyId))
    if (!hasSharedCompany) {
      return res.status(403).json(createErrorResponse('Voce nao tem permissao para reenviar convite deste usuario', 403))
    }

    if (usuario.isActive && usuario.emailVerified) {
      return res.status(400).json(createErrorResponse('Este usuario ja aceitou o convite', 400))
    }

    const inviteCompanyName = usuario.company?.name || usuario.companyAccess[0]?.company?.name
    await sendTeamInviteEmail({
      email: usuario.email,
      name: usuario.name,
      companyName: inviteCompanyName,
      userId: usuario.id,
    })

    res.json(createSuccessResponse({ sent: true }))
  } catch (error: any) {
    console.error('[Usuarios] Erro ao reenviar convite:', error)
    res.status(500).json(createErrorResponse(error.message || 'Erro ao reenviar convite', 500))
  }
})

router.put('/:id', auth(), requireCompanyOwner(), async (req, res) => {
  try {
    const id = Number(req.params.id)
    
    if (req.user?.type !== 'profissional') {
      return res.status(403).json(createErrorResponse('Somente o profissional pode editar membros da equipe', 403))
    }

    const ownership = await getOwnedCompanyIds(req.user.id)
    const professional = ownership?.professional

    if (!professional) {
      return res.status(400).json(createErrorResponse('Profissional não encontrado', 400))
    }
    
    const ownedCompanyIds = ownership!.ownedCompanyIds

    // Verificar se o usuário existe
    const usuario = await prisma.usuario.findUnique({ where: { id }, include: { companyAccess: true } })
    if (!usuario) {
      return res.status(404).json(createErrorResponse('Usuário não encontrado', 404))
    }

    // Só permite editar se o usuário tiver acesso a alguma clínica que o profissional seja dono
    const activeCompanyId = req.user.companyId!
    const belongsToActiveCompany = usuario.companyId === activeCompanyId
      || usuario.companyAccess.some((access) => access.companyId === activeCompanyId && access.isActive)
    if (!belongsToActiveCompany) {
      return res.status(403).json(createErrorResponse('Você não tem permissão para editar este usuário', 403))
    }

    const { name, email, password, role, isActive, companyIds, leadRoutingWeight } = req.body
    const preservePreviousLeadVisibility = req.body.preservePreviousLeadVisibility === true
    
    // Validações
    if (!name || !email) {
      return res.status(400).json(createErrorResponse('Nome e email são obrigatórios', 400))
    }

    if (password !== undefined && password !== '' && !isValidNewPassword(password)) {
      return res.status(400).json(createErrorResponse(PASSWORD_POLICY_MESSAGE, 400))
    }

    // Verificar se email já existe (exceto para o próprio usuário)
    const emailAddress = String(email).trim().toLowerCase()
    if (emailAddress !== usuario.email) {
      const existingUser = await prisma.usuario.findUnique({ where: { email: emailAddress } })
      if (existingUser) {
        return res.status(400).json(createErrorResponse('Email já cadastrado', 400))
      }
    }

    const data: any = { name, email: emailAddress, isActive }
    if (leadRoutingWeight !== undefined) data.leadRoutingWeight = Number(leadRoutingWeight)
    if (password) data.passwordHash = await bcrypt.hash(password, 10)
    if (usuario.isActive === false && isActive === true && !Array.isArray(companyIds)) {
      await assertCanAddUserToCompany(professional.id, activeCompanyId, id)
    }

    // Ao sair de uma funcao operacional, a responsabilidade atual deixa de conceder acesso.
    // Se o gestor optar por manter o historico, registramos explicitamente os leads atuais.
    let activeRequestedRole: any = null
    if (req.body.roleId !== undefined) {
      activeRequestedRole = await prisma.role.findFirst({
        where: { id: Number(req.body.roleId), companyId: activeCompanyId },
      })
      if (!activeRequestedRole) {
        return res.status(400).json(createErrorResponse('Cargo invalido para esta clinica', 400))
      }

      const activeAccess = usuario.companyAccess.find((access) => access.companyId === activeCompanyId && access.isActive)
      const previousRoleId = activeAccess?.roleId || (usuario.companyId === activeCompanyId ? usuario.roleId : null)
      const previousRole = previousRoleId
        ? await prisma.role.findFirst({ where: { id: previousRoleId, companyId: activeCompanyId } })
        : null

      if (previousRole && previousRole.id !== activeRequestedRole.id) {
        const previousAssignments: any[] = []
        if (previousRole.isSDR && !activeRequestedRole.isSDR) {
          previousAssignments.push({ sdrId: id }, { proposals: { some: { sdrId: id } } })
        }
        if (previousRole.isCloser && !activeRequestedRole.isCloser) {
          previousAssignments.push({ closerId: id }, { proposals: { some: { salespersonId: id } } })
        }
        if (previousRole.isSpecialist && !activeRequestedRole.isSpecialist) {
          previousAssignments.push({ especialistaId: id }, { proposals: { some: { specialistId: id } } })
        }

        if (previousAssignments.length > 0) {
          if (preservePreviousLeadVisibility) {
            const previousLeads = await prisma.lead.findMany({
              where: { companyId: activeCompanyId, OR: previousAssignments },
              select: { id: true },
            })
            if (previousLeads.length > 0) {
              await prisma.leadVisibilityGrant.createMany({
                data: previousLeads.map((lead) => ({
                  leadId: lead.id,
                  userId: id,
                  companyId: activeCompanyId,
                  reason: 'role_change',
                })),
                skipDuplicates: true,
              })
            }
          } else {
            await prisma.leadVisibilityGrant.deleteMany({
              where: { userId: id, companyId: activeCompanyId },
            })
          }
        }
      }
    }
    
    // Atualizar Múltiplas Clínicas
    if (Array.isArray(companyIds)) {
      const validCompanyIds = Array.from(new Set(
        companyIds.map((value: any) => Number(value)).filter(Boolean),
      )) as number[]
      if (validCompanyIds.some((companyId) => !ownedCompanyIds.includes(companyId))) {
        return res.status(403).json(createErrorResponse('Uma das clinicas selecionadas nao pertence a sua conta', 403))
      }
      
      if (validCompanyIds.length > 0) {
        const existingCompanyIds = Array.from(new Set([
          ...(usuario.companyId ? [usuario.companyId] : []),
          ...usuario.companyAccess.filter((access) => access.isActive).map((access) => access.companyId),
        ]))

        for (const cId of validCompanyIds) {
          if (
            isActive !== false
            && (!existingCompanyIds.includes(cId) || usuario.isActive === false)
          ) {
            try {
              await assertCanAddUserToCompany(professional.id, cId, id)
            } catch (error: any) {
              if (error instanceof BillingLimitError) {
                return res.status(error.status).json(createErrorResponse(error.message, error.status, {
                  limitType: error.limitType,
                  addonCode: error.addonCode,
                  used: error.used,
                  limit: error.limit,
                  targetCompanyId: cId,
                }))
              }
              throw error
            }
          }
        }
        const primaryCompanyId = validCompanyIds.includes(activeCompanyId) ? activeCompanyId : validCompanyIds[0]
        await ensureCompanyDefaults(prisma, primaryCompanyId, professional.id)
        const requestedRole = req.body.roleId
          ? (primaryCompanyId === activeCompanyId
              ? activeRequestedRole
              : await prisma.role.findFirst({ where: { id: Number(req.body.roleId), companyId: primaryCompanyId } }))
          : null
        if (req.body.roleId && !requestedRole) {
          return res.status(400).json(createErrorResponse('Cargo invalido para a clinica principal', 400))
        }
        const defaultRole = await prisma.role.findUnique({
          where: { companyId_value: { companyId: primaryCompanyId, value: 'comercial' } },
        })
        const roleValue = requestedRole?.value || defaultRole?.value || 'comercial'

        await prisma.userCompanyAccess.deleteMany({
          where: { userId: id, companyId: { in: ownedCompanyIds } }
        });
        
        // Insere os novos
        for (const cId of validCompanyIds) {
          await ensureCompanyDefaults(prisma, cId, professional.id)
          const companyRole = await prisma.role.findUnique({
            where: { companyId_value: { companyId: cId, value: roleValue } },
          })
          await prisma.userCompanyAccess.create({
            data: { userId: id, companyId: cId, roleId: companyRole?.id || null, isActive: isActive !== false }
          });
        }

        const primaryRole = await prisma.role.findUnique({
          where: { companyId_value: { companyId: primaryCompanyId, value: roleValue } },
        })
        data.companyId = primaryCompanyId
        data.roleId = primaryRole?.id || null
      }
    } else if (req.body.roleId !== undefined) {
      await prisma.userCompanyAccess.updateMany({
        where: { userId: id, companyId: activeCompanyId },
        data: { roleId: activeRequestedRole.id },
      })
      if (usuario.companyId === activeCompanyId) data.roleId = activeRequestedRole.id
    }
    
    const updated = await prisma.usuario.update({ 
      where: { id }, 
      data,
      include: { company: { select: teamCompanySelect }, role: true, companyAccess: true }
    })
    
    res.json(createSuccessResponse(withoutSensitiveUserFields(updated)))
  } catch (error: any) {
    console.error('[Usuarios] Erro ao atualizar usuário:', error)
    if (error.code === 'P2025') {
      return res.status(404).json(createErrorResponse('Usuário não encontrado', 404))
    }
    res.status(500).json(createErrorResponse(error.message || 'Erro ao atualizar usuário', 500))
  }
})

router.get('/:id/lead-transfer', auth(), requireCompanyOwner(), async (req, res) => {
  try {
    const id = Number(req.params.id)
    if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json(createErrorResponse('Membro inválido.', 400))
    res.json(createSuccessResponse(await leadTransferPreview(prisma, req.user!.companyId!, id)))
  } catch (error) {
    if (error instanceof LeadTransferError) return res.status(error.status).json(createErrorResponse(error.message, error.status))
    console.error('[Usuarios] Erro ao consultar transferência de leads:', error)
    res.status(500).json(createErrorResponse('Erro ao consultar transferência.', 500))
  }
})

router.post('/:id/lead-transfer', auth(), requireCompanyOwner(), async (req, res) => {
  try {
    const id = Number(req.params.id)
    const { targetId, expectedTotal, expectedCompanyId } = req.body || {}
    if (expectedCompanyId !== req.user!.companyId) {
      return res.status(409).json(createErrorResponse('A clínica ativa mudou. Reabra o membro da equipe e confirme novamente.', 409))
    }
    if (![id, targetId].every(value => Number.isSafeInteger(value) && value > 0) || !Number.isSafeInteger(expectedTotal) || expectedTotal < 0) {
      return res.status(400).json(createErrorResponse('Informe um membro de destino e atualize a prévia dos leads.', 400))
    }
    res.json(createSuccessResponse(await transferMemberLeads(prisma, req.user!.companyId!, id, targetId, expectedTotal)))
  } catch (error: any) {
    if (error instanceof LeadTransferError) return res.status(error.status).json(createErrorResponse(error.message, error.status))
    if (error.code === 'P2034') return res.status(409).json(createErrorResponse('Os dados foram alterados durante a transferência. Atualize a prévia e tente novamente.', 409))
    console.error('[Usuarios] Erro ao transferir leads:', error)
    res.status(500).json(createErrorResponse('Erro ao transferir leads.', 500))
  }
})

router.post('/delegated', auth(), requireClinicAdministration('gerenciarEquipe'), async (req, res) => {
  const parsed = delegatedInvite.safeParse(req.body)
  if (!parsed.success) return res.status(400).json(createErrorResponse('Informe apenas o nome e o e-mail do colaborador.', 400))
  const companyId = req.user!.companyId!
  const { name } = parsed.data
  const email = parsed.data.email.toLowerCase()

  try {
    const company = await prisma.empresa.findFirst({ where: { id: companyId, isActive: true }, select: { ownerId: true, name: true } })
    if (!company?.ownerId) return res.status(404).json(createErrorResponse('Clínica não encontrada.', 404))
    await assertCanAddUserToCompany(company.ownerId, companyId)
    const member = await prisma.$transaction(async tx => {
      const role = await tx.role.upsert({
        where: { companyId_value: { companyId, value: 'convite_equipe' } },
        create: { companyId, professionalId: company.ownerId!, value: 'convite_equipe', name: 'Aguardando cargo' },
        update: {},
        include: { permissions: { where: { hasAccess: true }, select: { id: true } } },
      })
      if (role.isAdmin || role.isManager || role.isSpecialist || role.isSDR || role.isCloser || role.permissions.length) return null
      return tx.usuario.create({
        data: {
          companyId, roleId: role.id, name, email, passwordHash: '', emailVerified: false,
          companyAccess: { create: { companyId, roleId: role.id } },
        },
        select: { id: true, name: true, email: true },
      })
    })
    if (!member) return res.status(409).json(createErrorResponse('O cargo de entrada possui permissões. Peça ao proprietário para enviar este convite.', 409))
    try {
      await sendTeamInviteEmail({ userId: member.id, email, name, companyName: company.name })
    } catch (error) {
      await prisma.usuario.deleteMany({ where: { id: member.id, companyId, passwordHash: '', emailVerified: false } })
      throw error
    }
    return res.status(201).json(createSuccessResponse(member))
  } catch (error: any) {
    if (error instanceof BillingLimitError) return res.status(error.status).json(createErrorResponse(error.message, error.status))
    if (error.code === 'P2002') return res.status(409).json(createErrorResponse('Este e-mail já está cadastrado. O proprietário pode revisar o acesso da conta.', 409))
    console.error('[Usuarios] Erro no convite delegado:', error)
    return res.status(500).json(createErrorResponse('Não foi possível enviar o convite.', 500))
  }
})

router.delete('/delegated/:id', auth(), requireClinicAdministration('gerenciarEquipe'), async (req, res) => {
  const id = Number(req.params.id)
  const companyId = req.user!.companyId!
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json(createErrorResponse('Colaborador inválido.', 400))
  if (req.user?.type === 'usuario' && req.user.id === id) return res.status(403).json(createErrorResponse('Peça ao proprietário para remover seu acesso.', 403))

  try {
    const outcome = await prisma.$transaction(async tx => {
      await tx.$queryRaw`
        SELECT u.id FROM usuarios u WHERE u.id = ${id} AND (
          (u.company_id = ${companyId} AND NOT EXISTS (SELECT 1 FROM user_company_access a WHERE a.user_id = u.id))
          OR EXISTS (SELECT 1 FROM user_company_access a WHERE a.user_id = u.id AND a.company_id = ${companyId} AND a.is_active)
        ) FOR UPDATE`
      const member = await tx.usuario.findFirst({
        where: { id, OR: [{ companyId, companyAccess: { none: {} } }, { companyAccess: { some: { companyId, isActive: true } } }] },
        select: { companyId: true, roleId: true, companyAccess: { select: { companyId: true, roleId: true, isActive: true } } },
      })
      if (!member) return 404
      const access = member.companyAccess.find(entry => entry.companyId === companyId)
      const roleId = access?.roleId ?? (member.companyId === companyId ? member.roleId : null)
      const role = roleId ? await tx.role.findFirst({
        where: { id: roleId, companyId },
        select: { isAdmin: true, isManager: true, permissions: {
          where: { module: { code: 'administracao_clinica' } }, select: { subPermissions: true },
        } },
      }) : null
      if (role?.isAdmin || role?.isManager || role?.permissions.some(permission => {
        const flags = permission.subPermissions as Record<string, unknown> | null
        return flags?.gerenciarEquipe === true
      })) return 403

      await tx.userCompanyAccess.upsert({
        where: { userId_companyId: { userId: id, companyId } },
        create: { userId: id, companyId, roleId, isActive: false },
        update: { isActive: false },
      })
      await tx.userCompanyPermission.deleteMany({ where: { userId: id, companyId } })
      if (member.companyId === companyId) {
        const replacement = member.companyAccess.find(entry => entry.companyId !== companyId && entry.isActive)
        await tx.usuario.update({ where: { id }, data: replacement
          ? { companyId: replacement.companyId, roleId: replacement.roleId }
          : { isActive: false } })
        if (!replacement) await tx.emailVerificationToken.updateMany({
          where: { userId: id, type: EMAIL_TOKEN_TYPES.teamInvite, usedAt: null }, data: { usedAt: new Date() },
        })
      }
      return 200
    })
    if (outcome === 404) return res.status(404).json(createErrorResponse('Colaborador não encontrado nesta clínica.', 404))
    if (outcome === 403) return res.status(403).json(createErrorResponse('A remoção de gestores e administradores é reservada ao proprietário.', 403))
    return res.json(createSuccessResponse({ id, removedFromCompanyId: companyId }))
  } catch (error) {
    console.error('[Usuarios] Erro na remoção delegada:', error)
    return res.status(500).json(createErrorResponse('Não foi possível remover o acesso.', 500))
  }
})

router.delete('/:id', auth(), requireCompanyOwner(), async (req, res) => {
  try {
    const id = Number(req.params.id)
    
    if (req.user?.type !== 'profissional') {
      return res.status(403).json(createErrorResponse('Somente o profissional pode excluir membros da equipe', 403))
    }

    const companyId = req.user.companyId!

    // Verificar se o usuário pertence à mesma empresa
    const usuario = await prisma.usuario.findFirst({
      where: {
        id,
        OR: [
          { companyId },
          { companyAccess: { some: { companyId } } },
        ],
      },
      include: { companyAccess: true },
    })
    if (!usuario) {
      return res.status(404).json(createErrorResponse('Usuário não encontrado', 404))
    }

    const remainingAccess = usuario.companyAccess.filter((access) => access.companyId !== companyId)
    await prisma.$transaction(async (tx) => {
      await tx.userCompanyPermission.deleteMany({ where: { userId: id, companyId } })
      await tx.userCompanyAccess.deleteMany({ where: { userId: id, companyId } })

      if (remainingAccess.length === 0) {
        await tx.usuario.delete({ where: { id } })
      } else if (usuario.companyId === companyId) {
        await tx.usuario.update({
          where: { id },
          data: {
            companyId: remainingAccess[0].companyId,
            roleId: remainingAccess[0].roleId,
          },
        })
      }
    })
    res.json(createSuccessResponse({ id, removedFromCompanyId: companyId }))
  } catch (error: any) {
    console.error('[Usuarios] Erro ao deletar usuário:', error)
    if (error.code === 'P2025') {
      return res.status(404).json(createErrorResponse('Usuário não encontrado', 404))
    }
    res.status(500).json(createErrorResponse(error.message || 'Erro ao deletar usuário', 500))
  }
})
