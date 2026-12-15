import { clinicRoster } from '../services/clinic-mode.js'
import { Router } from 'express'
import { createAppointmentSafely, updateAppointmentSafely, AppointmentConflict, AppointmentScheduleConflict, InvalidAppointmentRange, lockAppointmentResource } from '../services/appointment-booking.js'
import { prisma } from '../prisma.js'
import { auth, requireCompanyOwner, requireModule } from '../middleware/auth.js'
import { createErrorResponse, createSuccessResponse, parsePagination } from '../utils/response.js'
import {
  assertClientBelongsToCompany,
  assertUserBelongsToCompany,
  getCompanyOwnerProfessionalId,
  assertProfessionalBelongsToCompany
} from '../services/tenant.js'
import { logAudit } from '../utils/audit.js'
import { deleteAppointmentFromGoogle, syncAppointmentToGoogle } from '../services/google-calendar.js'
import { actionPermissions, hasActionPermission } from '../middleware/action-permissions.js'
import { resolveOperationStage } from '../services/funnel-operations.js'
import { stageBehavior } from '../utils/funnel-stages.js'
import { bookingRuleConflicts, loadBookingRules, localTime, validCalendarDate } from '../services/clinic-booking-rules.js'
import { fromZonedTime } from 'date-fns-tz'
import { getAgendaSetup, saveAgendaRules } from './agenda-rules-handlers.js'

export const router = Router()
router.use(auth(), actionPermissions('agendamentos'))
router.get('/profissionais', requireModule('agendamentos'), async (req, res, next) => {
  try {
    const { professionals, specialists, sdrs } = await clinicRoster(prisma, req.user!.companyId!)
    res.json(createSuccessResponse({ professionals, specialists, sdrs }))
  } catch (error) { next(error) }
})
router.get('/regras', requireModule('agendamentos'), requireCompanyOwner(), getAgendaSetup)
router.put('/regras', requireModule('agendamentos'), requireCompanyOwner(), saveAgendaRules)

const APPOINTMENT_STATUSES = new Set(['agendado', 'confirmado', 'cancelado', 'concluido'])

function parseAppointmentRange(startTime: unknown, endTime: unknown) {
  if (typeof startTime !== 'string' || typeof endTime !== 'string' || !validCalendarDate(startTime.slice(0, 10)) || !validCalendarDate(endTime.slice(0, 10))) return null
  const start = new Date(startTime)
  const end = new Date(endTime)
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) return null
  return { start, end }
}

function scheduleError(error: unknown, res: import('express').Response) {
  if (error instanceof AppointmentScheduleConflict) {
    res.status(409).json(createErrorResponse(error.message, 409, { reason: 'schedule_conflict', conflicts: error.conflicts, canOverride: error.canOverride }))
    return true
  }
  if (error instanceof InvalidAppointmentRange) {
    res.status(400).json(createErrorResponse(error.message, 400))
    return true
  }
  return false
}

router.get('/', auth(), requireModule('agendamentos'), async (req, res) => {
  const { skip, take, page, pageSize } = parsePagination(req.query)
  const { professionalId, clientId, status, isUsuario } = req.query as any
  let profId: number | undefined;
  const companyId = req.user?.companyId;

  if (professionalId) {
    const requestedId = Number(professionalId)
    if (!Number.isInteger(requestedId) || requestedId <= 0) {
      return res.status(400).json(createErrorResponse('Profissional inválido', 400))
    }
    try {
      if (isUsuario === 'true') {
        await assertUserBelongsToCompany(requestedId, companyId)
      } else {
        await assertProfessionalBelongsToCompany(requestedId, companyId)
        profId = requestedId
      }
    } catch {
      return res.status(404).json(createErrorResponse('Profissional não encontrado nesta clínica', 404))
    }
  } else if (req.user?.type === 'profissional') {
    profId = req.user.id;
  } else if (req.user?.type === 'usuario') {
    profId = await getCompanyOwnerProfessionalId(companyId)
  }

  if (!profId && isUsuario !== 'true') {
    return res.json(createSuccessResponse([], { page, pageSize, total: 0 }));
  }

  const where: any = isUsuario === 'true'
    ? { especialistaId: Number(professionalId) }
    : { professionalId: profId, especialistaId: null };
  if (companyId) {
    where.companyId = companyId;
  }
  if (clientId) where.clientId = Number(clientId)
  if (status) where.status = status
  if (!await hasActionPermission(req, 'agendamentos', 'verAgendamentosAlheios')) {
    where.OR = req.user!.type === 'usuario'
      ? [{ sdrId: req.user!.id }, { especialistaId: req.user!.id }, { lead: { sdrId: req.user!.id } }, { lead: { closerId: req.user!.id } }]
      : [{ professionalId: req.user!.id }]
  }

  const [items, total] = await Promise.all([
    prisma.appointment.findMany({
      where,
      skip,
      take,
      orderBy: [{ startTime: 'desc' }, { id: 'desc' }],
      include: { 
        professional: true, 
        client: true, 
        lead: { include: { proposals: true } }, 
        service: true, 
        appointmentLogs: true, 
        payments: true,
        sdr: { select: { id: true, name: true,  } },
        especialista: { select: { id: true, name: true,  } }
      }
    }),
    prisma.appointment.count({ where })
  ])

    let restrictedRole: any = null;
    if (req.user?.type === 'usuario') {
      const [dbUser, access] = await Promise.all([
        prisma.usuario.findUnique({ where: { id: req.user.id }, include: { role: true } }),
        prisma.userCompanyAccess.findUnique({ where: { userId_companyId: { userId: req.user.id, companyId: req.user.companyId! } }, include: { role: true } }),
      ]);
      const role = access?.role || (dbUser?.companyId === req.user.companyId ? dbUser.role : null);
      if (!role?.isAdmin && !role?.isManager) restrictedRole = role || {};
    }

    const maskedItems = items.map(item => {
      if (restrictedRole) {
        let isMine = false;
        if (restrictedRole.isSDR) {
          isMine = item.sdrId === req.user!.id || item.lead?.sdrId === req.user!.id || !!item.lead?.proposals?.some((p: any) => p.sdrId === req.user!.id);
        }
        if (restrictedRole.isCloser) {
          isMine = isMine || item.especialistaId === req.user!.id || item.lead?.closerId === req.user!.id || !!item.lead?.proposals?.some((p: any) => p.salespersonId === req.user!.id);
        }
        if (!isMine) {
          return {
            id: item.id, startTime: item.startTime, endTime: item.endTime, status: item.status,
            professionalId: item.professionalId,
            client: { name: 'Horário Reservado (Ocupado)' }, lead: null,
            notes: 'Reservado por outro membro da equipe',
          };
        }
      }
      return item;
    });

  res.json(createSuccessResponse(maskedItems, { page, pageSize, total }))
})

// Check availability (olheiro em tempo real)
router.get('/check-availability', auth(), requireModule('agendamentos'), async (req, res) => {
  try {
    const { professionalId, startTime, endTime } = req.query as any
    if (!professionalId || !startTime || !endTime) {
      return res.status(400).json(createErrorResponse('Parâmetros incompletos', 400))
    }

    const parsedProfessionalId = Number(professionalId)
    if (!Number.isInteger(parsedProfessionalId) || parsedProfessionalId <= 0) {
      return res.status(400).json(createErrorResponse('Profissional inválido', 400))
    }

    try {
      await assertProfessionalBelongsToCompany(parsedProfessionalId, req.user?.companyId)
    } catch {
      return res.status(404).json(createErrorResponse('Profissional não encontrado nesta clínica', 404))
    }

    const conflicting = await prisma.appointment.findFirst({
      where: {
        professionalId: parsedProfessionalId,
        companyId: req.user!.companyId,
        status: { not: 'cancelado' },
        AND: [
          { startTime: { lt: new Date(endTime) } },
          { endTime: { gt: new Date(startTime) } }
        ]
      }
    })

    if (conflicting) {
      return res.json(createSuccessResponse({ available: false }))
    }
    return res.json(createSuccessResponse({ available: true }))
  } catch (error) {
    return res.status(500).json(createErrorResponse('Erro ao verificar disponibilidade', 500))
  }
})

// Horários disponíveis para um dia específico
router.get('/available-slots', auth(), requireModule('agendamentos'), async (req, res) => {
  try {
    const { professionalId, durationMinutes, isUsuario } = req.query as any
    let { date } = req.query as any
    if (!professionalId || typeof date !== 'string') {
      return res.status(400).json(createErrorResponse('Parâmetros incompletos', 400))
    }

    const parsedProfessionalId = Number(professionalId)
    if (!Number.isInteger(parsedProfessionalId) || parsedProfessionalId <= 0) {
      return res.status(400).json(createErrorResponse('Profissional inválido', 400))
    }

    try {
      if (isUsuario === 'true') {
        await assertUserBelongsToCompany(parsedProfessionalId, req.user?.companyId)
      } else {
        await assertProfessionalBelongsToCompany(parsedProfessionalId, req.user?.companyId)
      }
    } catch {
      return res.status(404).json(createErrorResponse('Profissional não encontrado nesta clínica', 404))
    }

    if (date.includes('/')) {
      const [day, month, year] = date.split('/');
      date = `${year}-${month}-${day}`;
    }
    if (!validCalendarDate(date)) return res.status(400).json(createErrorResponse('Informe uma data válida.', 400))

    const duration = Number(durationMinutes ?? 60)
    if (!Number.isInteger(duration) || duration < 1 || duration > 1440) return res.status(400).json(createErrorResponse('Informe uma duração válida.', 400))
    const SLOT_INTERVAL = 15 // minutos

    // Usa sempre a empresa ativa da sessão, nunca a empresa indicada pelo ID recebido.
    let openHourStr = "08:00";
    let closeHourStr = "20:00";

    const company = await prisma.empresa.findUnique({
      where: { id: req.user!.companyId! },
      select: { openHour: true, closeHour: true, ownerId: true }
    })
    if (!company) {
      return res.status(404).json(createErrorResponse('Clínica ativa não encontrada', 404))
    }
    openHourStr = company.openHour || openHourStr;
    closeHourStr = company.closeHour || closeHourStr;
    const rules = await loadBookingRules(prisma, req.user!.companyId!)
    const timezone = rules?.timezone || 'America/Sao_Paulo'

    const [openH, openM] = openHourStr.split(':').map(Number)
    const [closeH, closeM] = closeHourStr.split(':').map(Number)
    
    const startMinutes = openH * 60 + openM
    const endMinutes = closeH * 60 + closeM
    const totalMinutes = endMinutes - startMinutes

    const dayStart = fromZonedTime(`${date}T00:00:00.000`, timezone)
    const dayEnd = fromZonedTime(`${date}T23:59:59.999`, timezone)
    const whereClause: any = {
      companyId: req.user!.companyId,
      status: { not: 'cancelado' },
      startTime: { lte: dayEnd },
      endTime: { gt: dayStart }
    };
    if (isUsuario === 'true') {
      whereClause.especialistaId = parsedProfessionalId;
    } else {
      whereClause.professionalId = parsedProfessionalId;
      whereClause.especialistaId = null;
    }

    const existingAppointments = await prisma.appointment.findMany({
      where: whereClause,
      select: { startTime: true, endTime: true }
    })

    // Gera todos os slots possíveis
    const slots: string[] = []
    const now = new Date() // Tempo UTC atual

    for (let m = 0; m <= totalMinutes - duration; m += SLOT_INTERVAL) {
      const currentMin = startMinutes + m
      const slotHour   = Math.floor(currentMin / 60)
      const slotMinute = currentMin % 60
      
      const localClock = `${String(slotHour).padStart(2,'0')}:${String(slotMinute).padStart(2,'0')}`
      const slotStart = new Date(localTime(date, localClock, timezone))
      const slotEnd   = new Date(slotStart.getTime() + duration * 60000)

      // 1. Restrição de Passado: Não mostrar horários que já passaram se for hoje
      if (!Number.isFinite(+slotStart) || slotStart < now) {
        continue;
      }

      if (rules?.ownerSchedule && isUsuario !== 'true' && parsedProfessionalId === company.ownerId &&
          bookingRuleConflicts(rules, { professionalId: parsedProfessionalId, serviceId: Number(req.query.serviceId) || null,
            startTime: slotStart, endTime: slotEnd }).length) continue

      // 2. Verifica conflito com qualquer agendamento existente
      const hasConflict = existingAppointments.some(apt => {
        const aptStart = new Date(apt.startTime)
        const aptEnd   = new Date(apt.endTime)
        return slotStart < aptEnd && slotEnd > aptStart
      })

      if (!hasConflict) {
        slots.push(`${String(slotHour).padStart(2,'0')}:${String(slotMinute).padStart(2,'0')}`)
      }
    }

    return res.json({ ...createSuccessResponse(slots), timezone })
  } catch (error) {
    return res.status(500).json(createErrorResponse('Erro ao buscar horários disponíveis', 500))
  }
})

router.get('/:id', auth(), requireModule('agendamentos'), async (req, res) => {
  const id = Number(req.params.id)
  const item = await prisma.appointment.findFirst({
    where: { id, companyId: req.user!.companyId },
      include: {
        professional: { select: { id: true, name: true, specialization: true } },
        especialista: { select: { id: true, name: true } },
        client: true,
        lead: { include: { proposals: true } },
        service: true,
        appointmentLogs: true,
        payments: true,
      }
  })
  if (!item) return res.status(404).json(createErrorResponse('Agendamento não encontrado', 404))
    let restrictedRole: any = null;
    if (req.user?.type === 'usuario') {
      const [dbUser, access] = await Promise.all([
        prisma.usuario.findUnique({ where: { id: req.user.id }, include: { role: true } }),
        prisma.userCompanyAccess.findUnique({ where: { userId_companyId: { userId: req.user.id, companyId: req.user.companyId! } }, include: { role: true } }),
      ]);
      const role = access?.role || (dbUser?.companyId === req.user.companyId ? dbUser.role : null);
      if (!role?.isAdmin && !role?.isManager) restrictedRole = role || {};
    }

    if (restrictedRole) {
      let isMine = false;
      if (restrictedRole.isSDR) {
        isMine = item.sdrId === req.user!.id || item.lead?.sdrId === req.user!.id || !!item.lead?.proposals?.some((p: any) => p.sdrId === req.user!.id);
      }
      if (restrictedRole.isCloser) {
        isMine = isMine || item.especialistaId === req.user!.id || item.lead?.closerId === req.user!.id || !!item.lead?.proposals?.some((p: any) => p.salespersonId === req.user!.id);
      }
      if (!isMine) {
        return res.json(createSuccessResponse({
          id: item.id, startTime: item.startTime, endTime: item.endTime, status: item.status,
          professionalId: item.professionalId,
          client: { name: 'Horário Reservado (Ocupado)' }, lead: null,
          notes: 'Reservado por outro membro da equipe',
        }));
      }
    }

  res.json(createSuccessResponse(item))
})

router.post('/', auth(), requireModule('agendamentos'), async (req, res) => {
  try {
    const { clientId, leadId, tags, serviceId, startTime, endTime, status, notes, sdrId, especialistaId, consultationAmount, consultationPaymentMethod } = req.body
    const range = parseAppointmentRange(startTime, endTime)
    if (!range) {
      return res.status(400).json(createErrorResponse('Informe um período válido para o agendamento.', 400))
    }
    if (status !== undefined && !APPOINTMENT_STATUSES.has(status)) {
      return res.status(400).json(createErrorResponse('Status de agendamento inválido.', 400))
    }
    
    let professionalId: number;
    if (req.body.professionalId) {
      professionalId = Number(req.body.professionalId);
      await assertProfessionalBelongsToCompany(professionalId, req.user?.companyId);
    } else {
      professionalId = await getCompanyOwnerProfessionalId(req.user?.companyId);
    }

    let finalSdrId = sdrId ? Number(sdrId) : null;
    let finalEspecialistaId = especialistaId ? Number(especialistaId) : null;

    if (clientId) {
      await assertClientBelongsToCompany(Number(clientId), req.user?.companyId);
      if (!finalSdrId || !finalEspecialistaId) {
        const client = await prisma.client.findUnique({
          where: { id: Number(clientId) },
          include: { originLead: { select: { sdrId: true, closerId: true } } }
        });
        if (client?.originLead) {
          if (!finalSdrId && client.originLead.sdrId) finalSdrId = client.originLead.sdrId;
          if (!finalEspecialistaId && client.originLead.closerId) finalEspecialistaId = client.originLead.closerId;
        }
      }
    }

    if (leadId) {
      const lead = await prisma.lead.findFirst({
        where: { id: Number(leadId), companyId: req.user!.companyId },
        select: { id: true, sdrId: true, closerId: true },
      })
      if (!lead) return res.status(400).json(createErrorResponse('Lead inválido para esta clínica', 400))
      
      if (!finalSdrId && lead.sdrId) finalSdrId = lead.sdrId;
      if (!finalEspecialistaId && lead.closerId) finalEspecialistaId = lead.closerId;
    }
    if (serviceId) {
      const service = await prisma.catalogItem.findFirst({
        where: { id: Number(serviceId), companyId: req.user!.companyId! },
        select: { id: true },
      })
      if (!service) return res.status(400).json(createErrorResponse('Serviço inválido para esta clínica', 400))
    }
    const mode = await clinicRoster(prisma, req.user!.companyId!)
    if (especialistaId && !mode.specialists.some(member => member.id === Number(especialistaId))) {
      return res.status(400).json(createErrorResponse('Escolha um especialista ativo desta clínica.', 400))
    }
    if (!especialistaId && (req.body.professionalId || !mode.specialists.some(member => member.id === finalEspecialistaId))) {
      finalEspecialistaId = null
    }
    if (!sdrId && !mode.sdrs.some(member => member.id === finalSdrId)) finalSdrId = null
    if (mode.soleProvider) {
      if (especialistaId || professionalId !== mode.soleProvider.id) {
        return res.status(400).json(createErrorResponse('Atualize a agenda e escolha um profissional ativo.', 400))
      }
      finalEspecialistaId = null
      if (mode.individual) finalSdrId = null
    }
    if (finalSdrId) await assertUserBelongsToCompany(finalSdrId, req.user?.companyId)
    if (finalEspecialistaId) await assertUserBelongsToCompany(finalEspecialistaId, req.user?.companyId)

    const created = await createAppointmentSafely({
      data: { 
        professionalId, 
        companyId: req.user.companyId,
        clientId: clientId ? Number(clientId) : null, 
        leadId: leadId ? Number(leadId) : null,
        serviceId: serviceId ? Number(serviceId) : null, 
        startTime: range.start,
        endTime: range.end,
        status: status || 'agendado', 
        notes,
        sdrId: finalSdrId,
        especialistaId: finalEspecialistaId
      },
      include: { 
        professional: { select: { id: true, name: true, specialization: true } }, client: true, lead: true, service: true, appointmentLogs: true, payments: true,
        sdr: { select: { id: true, name: true,  } },
        especialista: { select: { id: true, name: true,  } }
      }
    }, prisma, { override: req.body.overrideSchedule === true, ownerId: req.user?.isCompanyOwner ? req.user.id : undefined, tags: Array.isArray(tags) ? tags : undefined })

    // Create consultation payment if provided
    if (consultationAmount && consultationPaymentMethod && Number(consultationAmount) > 0) {
      let paymentClientId = created.clientId;
      const finalLeadId = created.leadId;
      
      if (!paymentClientId && finalLeadId) {
        const lead = await prisma.lead.findUnique({ where: { id: finalLeadId } });
        if (lead) {
          if (lead.convertedToClientId) {
            paymentClientId = lead.convertedToClientId;
          } else {
            // Auto-convert to client to receive the payment
            const newClient = await prisma.client.create({
              data: {
                professionalId,
                companyId: req.user.companyId,
                name: lead.name,
                email: lead.email || null,
                phone: lead.phone || null,
                notes: lead.notes || null,
                avatar: lead.avatar || null,
              }
            });
            await prisma.lead.update({
              where: { id: finalLeadId },
              data: { convertedToClientId: newClient.id, convertedAt: new Date() }
            });
            paymentClientId = newClient.id;
            
            // Link appointment to this new client
            await prisma.appointment.update({
              where: { id: created.id },
              data: { clientId: paymentClientId }
            });
          }
        }
      }

      if (paymentClientId) {
        await prisma.payment.create({
          data: {
            appointmentId: created.id,
            clientId: paymentClientId,
            professionalId,
            companyId: req.user.companyId,
            amount: Number(consultationAmount),
            method: consultationPaymentMethod,
            status: 'pago',
            date: new Date(),
          }
        });
      }
    }

    const synced = await syncAppointmentToGoogle(created.id)
    
    logAudit(req.user, 'CRIAR_AGENDAMENTO', 'Appointment', created.id)
    
    res.status(201).json(createSuccessResponse(synced || created))
  } catch (error: any) {
    if (scheduleError(error, res)) return
    console.error('[Appointments] Erro ao criar agendamento:', error)
    res.status(error instanceof AppointmentConflict ? 409 : 500).json(createErrorResponse(error.message || 'Erro ao criar agendamento', error instanceof AppointmentConflict ? 409 : 500))
  }
})

router.put('/:id', auth(), requireModule('agendamentos'), async (req, res) => {
  try {
    const id = Number(req.params.id)
    const { clientId, serviceId, startTime, endTime, status, notes, sdrId, especialistaId } = req.body

    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json(createErrorResponse('Agendamento inválido.', 400))
    }
    if (status !== undefined && !APPOINTMENT_STATUSES.has(status)) {
      return res.status(400).json(createErrorResponse('Status de agendamento inválido.', 400))
    }

    const current = await prisma.appointment.findFirst({ where: { id, companyId: req.user!.companyId } });
    if (!current) return res.status(404).json(createErrorResponse('Agendamento não encontrado', 404));

    const range = parseAppointmentRange(
      startTime === undefined ? current.startTime.toISOString() : startTime,
      endTime === undefined ? current.endTime.toISOString() : endTime,
    )
    if (!range) {
      return res.status(400).json(createErrorResponse('Informe um período válido para o agendamento.', 400))
    }

    let professionalId = current.professionalId;
    if (req.body.professionalId) {
      professionalId = Number(req.body.professionalId);
      await assertProfessionalBelongsToCompany(professionalId, req.user?.companyId);
    }
    if (clientId) await assertClientBelongsToCompany(Number(clientId), req.user?.companyId)
    if (serviceId) {
      const service = await prisma.catalogItem.findFirst({
        where: { id: Number(serviceId), companyId: req.user!.companyId! },
        select: { id: true },
      })
      if (!service) return res.status(400).json(createErrorResponse('Serviço inválido para esta clínica', 400))
    }
    if (sdrId) await assertUserBelongsToCompany(Number(sdrId), req.user?.companyId)
    if (especialistaId) await assertUserBelongsToCompany(Number(especialistaId), req.user?.companyId)

    // Verificar se o usuário tem permissão sobre este profissional
    let canEdit = false;
    if (req.user?.type === 'profissional' && current.professionalId === req.user.id) {
      canEdit = true;
    } else if (req.user?.type === 'usuario') {
      const empresa = await prisma.empresa.findUnique({ where: { id: req.user.companyId! }, select: { ownerId: true } });
      if (empresa?.ownerId === current.professionalId) {
        canEdit = true;
      }
    }

    if (!canEdit) return res.status(403).json(createErrorResponse('Acesso negado', 403));

    const updated = await updateAppointmentSafely({
      where: { id },
      data: { 
        professionalId: req.body.professionalId ? Number(req.body.professionalId) : undefined,
        clientId: clientId ? Number(clientId) : undefined, 
        serviceId: serviceId ? Number(serviceId) : undefined, 
        startTime: startTime !== undefined ? range.start : undefined,
        endTime: endTime !== undefined ? range.end : undefined,
        status, 
        notes,
        sdrId: sdrId !== undefined ? (sdrId ? Number(sdrId) : null) : undefined,
        especialistaId: especialistaId !== undefined ? (especialistaId ? Number(especialistaId) : null) : undefined
      },
      include: { 
        lead: true, professional: { select: { id: true, name: true, specialization: true } }, client: true, service: true, appointmentLogs: true, payments: true,
        sdr: { select: { id: true, name: true,  } },
        especialista: { select: { id: true, name: true,  } }
      }
    }, req.user.companyId!, prisma, { override: req.body.overrideSchedule === true, ownerId: req.user?.isCompanyOwner ? req.user.id : undefined })

    const synced = await syncAppointmentToGoogle(updated.id)
  
  if (req.user?.type === 'profissional') {
    logAudit(req.user.id, 'ATUALIZAR_AGENDAMENTO', 'Appointment', id)
  }

  // Update Lead's isScheduled status
  if (updated.leadId) {
    const leadUpdateData: any = {};
    
    if (status === 'concluido') {
      const stagesAtOrAfterAttendance = new Set([
        'prospect_attended', 'comercial_consult', 'comercial_proposal', 'comercial_follow',
        'comercial_negotiation', 'comercial_closed', 'sales_payment', 'sales_contract', 'sales_post',
      ]);
      const currentStatus = updated.lead?.status || ''
      if (!stagesAtOrAfterAttendance.has(stageBehavior(currentStatus))) {
        const attendedStatus = await resolveOperationStage(prisma, req.user.companyId!, currentStatus, 'prospecting', 'prospect_attended')
        if (attendedStatus) leadUpdateData.status = attendedStatus
      }
      if (!updated.lead?.attendedAt) leadUpdateData.attendedAt = new Date();
    }

    if (status === 'cancelado') {
      const remainingAppointments = await prisma.appointment.count({
        where: { leadId: updated.leadId, id: { not: updated.id }, status: { not: 'cancelado' } }
      });
      leadUpdateData.isScheduled = remainingAppointments > 0;
    } else {
      leadUpdateData.isScheduled = true;
    }

    if (leadUpdateData.status && updated.lead) {
      const { status: nextStage, ...milestones } = leadUpdateData
      // A manual move during calendar sync takes priority over an automatic stage change.
      const moved = await prisma.lead.updateMany({
        where: { id: updated.leadId, status: updated.lead.status },
        data: { ...milestones, status: nextStage },
      })
      if (moved.count === 0) {
        await prisma.lead.update({ where: { id: updated.leadId }, data: milestones })
      }
    } else if (Object.keys(leadUpdateData).length > 0) {
      await prisma.lead.update({ 
        where: { id: updated.leadId }, 
        data: leadUpdateData 
      });
    }
  }
  
    res.json(createSuccessResponse(synced || updated))
  } catch (error: any) {
    if (scheduleError(error, res)) return
    console.error('[Appointments] Erro ao atualizar agendamento:', error)
    res.status(error instanceof AppointmentConflict ? 409 : 500).json(createErrorResponse(error.message || 'Erro ao atualizar agendamento', error instanceof AppointmentConflict ? 409 : 500))
  }
})

router.delete('/:id', auth(), requireModule('agendamentos'), async (req, res) => {
  const id = Number(req.params.id)

  const current = await prisma.appointment.findFirst({ where: { id, companyId: req.user!.companyId } });
  if (!current) return res.status(404).json(createErrorResponse('Agendamento não encontrado', 404));

  let canEdit = false;
  if (req.user?.type === 'profissional' && current.professionalId === req.user.id) {
    canEdit = true;
  } else if (req.user?.type === 'usuario') {
    const empresa = await prisma.empresa.findUnique({ where: { id: req.user.companyId! }, select: { ownerId: true } });
    if (empresa?.ownerId === current.professionalId) {
      canEdit = true;
    }
  }

  if (!canEdit && req.user?.role !== 'admin') {
    return res.status(403).json(createErrorResponse('Acesso negado', 403));
  }

  await deleteAppointmentFromGoogle(id)
  await prisma.$transaction(async tx => {
    await lockAppointmentResource(tx, current.companyId!)
    const removed = await tx.appointment.deleteMany({ where: { id, companyId: current.companyId } })
    if (removed.count && current.botAgentId) await tx.task.updateMany({ where: { companyId: current.companyId!, integrationKey: `bot-appointment:${id}` }, data: { status: 'completed' } })
  })
  
  if (current.leadId) {
    const remainingAppointments = await prisma.appointment.count({
      where: { leadId: current.leadId, status: { not: 'cancelado' } }
    });
    if (remainingAppointments === 0) {
      await prisma.lead.update({
        where: { id: current.leadId },
        data: { isScheduled: false }
      });
    }
  }

  if (req.user?.type === 'profissional') {
    logAudit(req.user.id, 'DELETAR_AGENDAMENTO', 'Appointment', id)
  }
  
  res.json(createSuccessResponse({ id }))
})
