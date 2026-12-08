import { Router } from 'express'
import { z } from 'zod'
import { prisma } from '../prisma.js'
import { auth, requireCompanyOwner, requireModule } from '../middleware/auth.js'
import { createErrorResponse, createSuccessResponse } from '../utils/response.js'
import {
  createGoogleCalendarAuthUrl,
  handleGoogleCalendarCallback,
  resyncCompanyAppointments,
} from '../services/google-calendar.js'
import { GoogleCalendarImportError, importGoogleCalendarAppointments, previewGoogleCalendarImport } from '../services/google-calendar-import.js'
import { loadBookingRules, startOfClinicDay } from '../services/clinic-booking-rules.js'

export const router = Router()

router.get('/status', auth(), requireModule('agendamentos'), async (req, res) => {
  try {
    const companyId = req.user?.companyId
    if (!companyId) return res.status(400).json(createErrorResponse('Empresa nao definida', 400))

    const connection = await prisma.googleCalendarConnection.findUnique({
      where: { companyId },
      select: {
        googleEmail: true,
        calendarId: true,
        status: true,
        lastSyncAt: true,
        lastError: true,
        updatedAt: true,
      },
    })

    const rules = await loadBookingRules(prisma, companyId)
    const pendingCount = await prisma.appointment.count({
      where: {
        companyId,
        googleImportSource: null,
        status: { not: 'cancelado' },
        startTime: { gte: startOfClinicDay(rules?.timezone) },
        googleSyncStatus: { in: ['pending', 'error', 'not_synced'] },
      },
    })

    if (!connection) {
      return res.json(createSuccessResponse({
        connected: false,
        status: 'disconnected',
        pendingCount,
      }))
    }

    res.json(createSuccessResponse({
      connected: connection.status === 'connected' || connection.status === 'error',
      ...connection,
      pendingCount,
    }))
  } catch (error: any) {
    res.status(500).json(createErrorResponse(error.message || 'Erro ao consultar Google Calendar', 500))
  }
})

router.get('/connect', auth(), requireModule('agendamentos'), requireCompanyOwner(), async (req, res) => {
  try {
    const companyId = req.user?.companyId
    if (!companyId || !req.user) return res.status(400).json(createErrorResponse('Empresa nao definida', 400))

    const url = createGoogleCalendarAuthUrl(companyId, req.user.id, req.user.type)
    res.json(createSuccessResponse({ url }))
  } catch (error: any) {
    res.status(500).json(createErrorResponse(error.message || 'Erro ao iniciar conexao com Google Calendar', 500))
  }
})

router.get('/callback', async (req, res) => {
  const { code, state, error } = req.query as { code?: string; state?: string; error?: string }
  const redirectBase = process.env.PUBLIC_APP_URL || process.env.APP_URL || process.env.FRONTEND_URL || '/'

  if (error) {
    return res.redirect(`${redirectBase.replace(/\/+$/, '')}/integracoes?channel=google-calendar&googleCalendar=error`)
  }

  if (!code || !state) {
    return res.redirect(`${redirectBase.replace(/\/+$/, '')}/integracoes?channel=google-calendar&googleCalendar=missing`)
  }

  try {
    await handleGoogleCalendarCallback(code, state)
    res.redirect(`${redirectBase.replace(/\/+$/, '')}/integracoes?channel=google-calendar&googleCalendar=connected`)
  } catch (err) {
    console.error('[GoogleCalendar] Callback error:', err)
    res.redirect(`${redirectBase.replace(/\/+$/, '')}/integracoes?channel=google-calendar&googleCalendar=error`)
  }
})

router.post('/disconnect', auth(), requireModule('agendamentos'), requireCompanyOwner(), async (req, res) => {
  try {
    const companyId = req.user?.companyId
    if (!companyId) return res.status(400).json(createErrorResponse('Empresa nao definida', 400))

    await prisma.googleCalendarConnection.deleteMany({ where: { companyId } })
    await prisma.appointment.updateMany({
      where: { companyId, googleImportSource: null },
      data: {
        googleEventId: null,
        googleCalendarId: null,
        googleSyncStatus: 'not_synced',
        googleSyncError: null,
      },
    })

    res.json(createSuccessResponse({ disconnected: true }))
  } catch (error: any) {
    res.status(500).json(createErrorResponse(error.message || 'Erro ao desconectar Google Calendar', 500))
  }
})

router.post('/resync', auth(), requireModule('agendamentos'), requireCompanyOwner(), async (req, res) => {
  try {
    const companyId = req.user?.companyId
    if (!companyId) return res.status(400).json(createErrorResponse('Empresa nao definida', 400))

    const result = await resyncCompanyAppointments(companyId)
    res.json(createSuccessResponse(result))
  } catch (error: any) {
    res.status(500).json(createErrorResponse(error.message || 'Erro ao sincronizar agenda', 500))
  }
})

const importSelection = z.union([z.object({ all: z.literal(true) }).strict(), z.object({
  source: z.string().regex(/^[a-f0-9]{64}$/),
  eventIds: z.array(z.string().min(1).max(1024)).min(1).max(25),
  specialistId: z.number().int().positive().max(2147483647).nullable(),
}).strict()])

function sendImportError(res: import('express').Response, error: unknown) {
  if (error instanceof GoogleCalendarImportError) {
    res.status(error.status).json(createErrorResponse(error.message, error.status))
    return
  }
  res.status(502).json(createErrorResponse('Não foi possível consultar a agenda do Google. Confira a conexão e tente novamente.', 502))
}

router.get('/import', auth(), requireModule('agendamentos'), requireCompanyOwner(), async (req, res) => {
  try {
    res.json(createSuccessResponse(await previewGoogleCalendarImport(req.user!.companyId!)))
  } catch (error) {
    sendImportError(res, error)
  }
})

router.post('/import', auth(), requireModule('agendamentos'), requireCompanyOwner(), async (req, res) => {
  const parsed = importSelection.safeParse(req.body)
  if (!parsed.success) return res.status(400).json(createErrorResponse('Selecione até 25 eventos e confira o responsável pela agenda.', 400))
  try {
    const companyId = req.user!.companyId!
    const selection = parsed.data
    const results = 'source' in selection
      ? await importGoogleCalendarAppointments(companyId, selection.source, selection.eventIds, selection.specialistId)
      : await importGoogleCalendarAppointments(companyId)
    res.json(createSuccessResponse({ results }))
  } catch (error) {
    sendImportError(res, error)
  }
})
