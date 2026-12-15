import { clinicMode } from '../services/clinic-mode.js'
import type { Request, Response } from 'express'
import { prisma } from '../prisma.js'
import { lockAppointmentResource } from '../services/appointment-booking.js'
import { botCatalog, botSpecialists } from '../services/bot-agenda.js'
import { bookingRuleReferencesValid, clinicBookingRulesSchema, loadBookingRules } from '../services/clinic-booking-rules.js'
import { createErrorResponse, createSuccessResponse } from '../utils/response.js'

export async function getAgendaSetup(req: Request, res: Response) {
  const companyId = req.user!.companyId!
  const [services, specialists, rules, mode] = await Promise.all([
    botCatalog(companyId), botSpecialists(companyId), loadBookingRules(prisma, companyId), clinicMode(prisma, companyId),
  ])
  res.json(createSuccessResponse({ services, specialists, rules, soleProvider: mode.soleProvider }))
}

export async function saveAgendaRules(req: Request, res: Response) {
  const parsed = clinicBookingRulesSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json(createErrorResponse('Confira os horários, períodos e vínculos informados.', 400))
  const companyId = req.user!.companyId!
  const updated = await prisma.$transaction(async tx => {
    await lockAppointmentResource(tx, companyId)
    if (!await bookingRuleReferencesValid(tx, companyId, parsed.data)) return false
    await tx.clinicBookingRules.upsert({ where: { companyId }, create: { companyId, rules: parsed.data }, update: { rules: parsed.data } })
    return true
  })
  if (!updated) return res.status(400).json(createErrorResponse('Use somente serviços e especialistas ativos desta clínica.', 400))
  res.json(createSuccessResponse(parsed.data))
}
