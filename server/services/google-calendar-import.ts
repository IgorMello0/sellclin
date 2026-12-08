import { createHash } from 'node:crypto'
import { prisma } from '../prisma.js'
import { AppointmentConflict, AppointmentScheduleConflict, createAppointmentSafely, InvalidAppointmentRange } from './appointment-booking.js'
import { botSpecialists } from './bot-agenda.js'
import { googleCalendarRequest, getConnection } from './google-calendar.js'
import { getCompanyOwnerProfessionalId } from './tenant.js'

type GoogleEvent = {
  id?: string
  summary?: string
  status?: string
  start?: { dateTime?: string }
  end?: { dateTime?: string }
  extendedProperties?: { private?: Record<string, string> }
}

type ImportOutcome = { id: string; status: 'imported' | 'duplicate' | 'unavailable' | 'failed'; message?: string }

export class GoogleCalendarImportError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

async function loadImportEvents(companyId: number, expectedSource?: string, selectedIds?: Set<string>) {
  const connection = await getConnection(companyId)
  if (!connection?.refreshToken) throw new GoogleCalendarImportError('Conecte o Google Calendar da clínica.', 409)
  const email = connection.googleEmail?.trim().toLowerCase()
  if (!email) throw new GoogleCalendarImportError('Reconecte o Google Calendar para identificar qual agenda está vinculada.', 409)
  const calendarId = connection.calendarId
  const source = createHash('sha256').update(JSON.stringify([companyId, email, calendarId])).digest('hex')
  if (expectedSource && source !== expectedSource) {
    throw new GoogleCalendarImportError('A conta Google mudou. Abra a lista de eventos novamente.', 409)
  }

  const now = Date.now()
  const end = now + 30 * 24 * 60 * 60 * 1000
  const query = new URLSearchParams({
    timeMin: new Date(now).toISOString(),
    timeMax: new Date(end).toISOString(),
    singleEvents: 'true',
    eventTypes: 'default',
    orderBy: 'startTime',
    maxResults: '250',
    fields: 'items(id,summary,status,start(dateTime),end(dateTime),extendedProperties/private),nextPageToken',
  })
  const events = new Map<string, { id: string; title: string; startTime: Date; endTime: Date }>()
  for (let page = 0; ; page += 1) {
    if (page === 10) throw new GoogleCalendarImportError('A agenda do Google tem eventos demais para listar neste período.', 422)
    const result = await googleCalendarRequest(connection, `/calendars/${encodeURIComponent(calendarId)}/events?${query}`) as {
      items?: GoogleEvent[]; nextPageToken?: string
    } | null
    for (const event of result?.items ?? []) {
      const { id, status, extendedProperties } = event
      if (!id || id.length > 1024 || status === 'cancelled' || (selectedIds && !selectedIds.has(id))) continue
      if (extendedProperties?.private?.salesclinAppointmentId || extendedProperties?.private?.salesclinCompanyId) continue
      const startTime = new Date(event.start?.dateTime ?? '')
      const endTime = new Date(event.end?.dateTime ?? '')
      if (!(+startTime >= now && +startTime < end && +endTime > +startTime)) continue
      events.set(id, { id, title: event.summary?.trim().slice(0, 200) || 'Consulta do Google Calendar', startTime, endTime })
    }
    if (!result?.nextPageToken || (selectedIds && events.size === selectedIds.size)) break
    query.set('pageToken', result.nextPageToken)
  }

  // The imported key uses the account as well as the calendar alias, which is often "primary".
  const existing = events.size ? await prisma.appointment.findMany({
    where: {
      companyId,
      googleEventId: { in: [...events.keys()] },
      OR: [{ googleImportSource: source }, { googleImportSource: null, googleCalendarId: calendarId }],
    },
    select: { googleEventId: true },
  }) : []
  return { source, calendarId, events, existing: new Set(existing.map(row => row.googleEventId)) }
}

export async function previewGoogleCalendarImport(companyId: number) {
  const [preview, specialists] = await Promise.all([loadImportEvents(companyId), botSpecialists(companyId)])
  return {
    source: preview.source,
    events: [...preview.events.values()].filter(event => !preview.existing.has(event.id)),
    specialists,
  }
}

export async function importGoogleCalendarAppointments(companyId: number, source: string, eventIds: string[], specialistId: number | null) {
  const professionalId = await getCompanyOwnerProfessionalId(companyId)
  if (specialistId !== null) {
    const specialists: { id: number }[] = await botSpecialists(companyId)
    if (!specialists.some(specialist => specialist.id === specialistId)) {
      throw new GoogleCalendarImportError('Especialista indisponível nesta clínica.', 400)
    }
  }
  const selected = new Set(eventIds)
  const current = await loadImportEvents(companyId, source, selected)
  const results: ImportOutcome[] = []
  for (const id of selected) {
    const event = current.events.get(id)
    if (current.existing.has(id)) {
      results.push({ id, status: 'duplicate' })
      continue
    }
    if (!event) {
      results.push({ id, status: 'unavailable', message: 'O evento foi alterado ou está fora do período de importação.' })
      continue
    }
    try {
      await createAppointmentSafely({
        data: {
          companyId, professionalId, especialistaId: specialistId,
          startTime: event.startTime, endTime: event.endTime, status: 'agendado',
          googleEventId: id, googleCalendarId: current.calendarId, googleSyncStatus: 'synced',
          googleImportSource: current.source, googleImportedTitle: event.title,
        },
      })
      results.push({ id, status: 'imported' })
    } catch (error) {
      const duplicate = await prisma.appointment.findFirst({
        where: { companyId, googleImportSource: current.source, googleEventId: id },
        select: { id: true },
      })
      if (duplicate) results.push({ id, status: 'duplicate' })
      else if (error instanceof AppointmentConflict || error instanceof AppointmentScheduleConflict || error instanceof InvalidAppointmentRange) {
        results.push({ id, status: 'failed', message: error.message })
      } else {
        console.error('[GoogleCalendar] Falha ao importar agendamento', { companyId })
        results.push({ id, status: 'failed', message: 'Não foi possível salvar esta consulta. Tente novamente.' })
      }
    }
  }
  return results
}
