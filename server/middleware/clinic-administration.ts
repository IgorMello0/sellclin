import type { RequestHandler } from 'express'
import { requireCompanyOwner, requirePermission } from './auth.js'
import { createErrorResponse } from '../utils/response.js'
import { canCompanyAccessModule } from '../services/billing.js'

export function requireClinicAdministration(permission: 'gerenciarEquipe' | 'gerenciarServicos' | 'gerenciarCadencias'): RequestHandler {
  const owner = requireCompanyOwner()
  const delegate = requirePermission('administracao_clinica', permission)
  const planModule = { gerenciarEquipe: null, gerenciarServicos: 'catalogos', gerenciarCadencias: 'funnel' }[permission]
  return async (req, res, next) => {
    const check = req.user?.type === 'profissional' ? owner : req.user?.type === 'usuario' ? delegate : null
    if (!check) return res.status(403).json(createErrorResponse('Acesso negado a esta função da clínica.', 403))

    return check(req, res, async error => {
      if (error) return next(error)
      try {
        if (planModule && !(await canCompanyAccessModule(req.user?.companyId, planModule)).hasAccess) {
          return res.status(403).json(createErrorResponse('Este módulo não está incluído no plano da clínica.', 403))
        }
        return next()
      } catch (error) {
        return next(error)
      }
    })
  }
}
