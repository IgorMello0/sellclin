// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const state = vi.hoisted(() => ({ db: {} as any, fetch: vi.fn() }))
vi.mock('../prisma.js', () => ({ prisma: state.db }))
vi.mock('./integration-http.js', () => ({ integrationHttpClient: { fetch: state.fetch } }))
import { companyProfileSelect, getCompanyProfile } from './company-profile'
import { encryptCredential, readCredentialData, credentialFields } from './integration-encryption'
import { syncAppointmentToGoogle, deleteAppointmentFromGoogle } from './google-calendar'
import { previewGoogleCalendarImport, importGoogleCalendarAppointments } from './google-calendar-import'

beforeEach(() => {
  state.fetch.mockReset()
  Object.assign(state.db, {
    empresa: { findUnique: vi.fn(async ({ select }: any) => {
      const row: any = { id: 4, name: 'Teste', metaToken: encryptCredential('secret', 'metaToken', Buffer.alloc(32, 2)) }
      return readCredentialData(Object.fromEntries(Object.keys(select).map(field => [field, row[field]])), Buffer.alloc(32, 3))
    }) },
    $queryRaw: vi.fn().mockResolvedValue([{ hasMetaToken: true, hasApiKey: false }]),
    appointment: {
      findUnique: vi.fn().mockResolvedValue({ id: 20, companyId: 4, googleEventId: 'event' }),
      update: vi.fn().mockResolvedValue({}),
    },
    googleCalendarConnection: {
      findUnique: vi.fn().mockRejectedValue(new Error('Não foi possível ler uma credencial criptografada')),
      update: vi.fn().mockResolvedValue({}),
    },
  })
})
afterEach(() => vi.unstubAllEnvs())
it('clinic profile remains readable with an unreadable token and preserves configured indicators', async () => {
  for (const field of [...credentialFields.Empresa, 'apiKeyHash']) expect(companyProfileSelect).not.toHaveProperty(field)
  const profile = await getCompanyProfile(4)
  expect(profile?.name).toBe('Teste')
  expect(profile?.hasMetaToken).toBe(true)
  expect(profile).not.toHaveProperty('metaToken')
})
it('Google decryption failure is recorded instead of failing the local appointment save', async () => {
  await expect(syncAppointmentToGoogle(20)).resolves.toBeNull()
  expect(state.db.appointment.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ googleSyncStatus: 'error' }) }))
  expect(state.db.googleCalendarConnection.update).toHaveBeenCalledWith(expect.objectContaining({ select: { id: true } }))
})
it('Google decryption failure does not block local appointment deletion', async () => {
  await expect(deleteAppointmentFromGoogle(20)).resolves.toBe(false)
  expect(state.db.appointment.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ googleSyncStatus: 'error' }) }))
})

function setupGoogleImport() {
  vi.stubEnv('GOOGLE_CALENDAR_CLIENT_ID', 'test-client')
  vi.stubEnv('GOOGLE_CALENDAR_CLIENT_SECRET', 'test-secret')
  state.db.googleCalendarConnection.findUnique.mockResolvedValue({
    id: 1, companyId: 4, status: 'connected', calendarId: 'primary', googleEmail: 'clinic@example.test',
    accessToken: 'test-token', refreshToken: 'test-refresh', expiryDate: BigInt(Date.now() + 3_600_000),
  })
  state.db.empresa.findUnique.mockResolvedValue({ ownerId: 7, isActive: true })
  state.db.usuario = { findMany: vi.fn().mockResolvedValue([{ id: 14, name: 'Especialista' }]) }
  state.db.$transaction = vi.fn(async callback => callback(state.db))
  Object.assign(state.db.appointment, {
    findFirst: vi.fn().mockResolvedValue(null),
    findMany: vi.fn().mockResolvedValue([{ googleEventId: 'existing' }]),
    create: vi.fn().mockResolvedValue({ id: 100 }),
  })
  const future = new Date(Date.now() + 3_600_000)
  const event = { summary: 'Avaliação', start: { dateTime: future.toISOString() }, end: { dateTime: new Date(+future + 1_800_000).toISOString() } }
  const pages = [
    {
      nextPageToken: 'second',
      items: [
        { ...event, id: 'existing' },
        { ...event, id: 'deleted', status: 'cancelled' },
        { ...event, id: 'already-exported', extendedProperties: { private: { salesclinCompanyId: '12' } } },
        { ...event, id: 'all-day', start: { date: '2026-12-10' } },
      ],
    },
    { items: [{ ...event, id: 'selected' }, { ...event, id: 'unselected' }] },
  ]
  state.fetch.mockImplementation(async (url: string) => {
    const page = new URL(url).searchParams.has('pageToken') ? pages[1] : pages[0]
    return { ok: true, status: 200, json: async () => page }
  })
}

it('previews only eligible Google events across pages and looks up existing events within the clinic', async () => {
  setupGoogleImport()
  const preview = await previewGoogleCalendarImport(4)
  expect(preview.events.map(event => event.id)).toEqual(['selected', 'unselected'])
  expect(state.fetch).toHaveBeenCalledTimes(2)
  expect(state.db.googleCalendarConnection.findUnique).toHaveBeenCalledWith({ where: { companyId: 4 } })
  expect(state.db.appointment.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: expect.objectContaining({ companyId: 4, googleEventId: { in: ['existing', 'selected', 'unselected'] } }),
  }))
})

it('only creates selected consultations, skips duplicates and rejects another clinic source', async () => {
  setupGoogleImport()
  const preview = await previewGoogleCalendarImport(4)
  const results = await importGoogleCalendarAppointments(4, preview.source, ['selected', 'existing'], 14)
  expect(results).toEqual([{ id: 'selected', status: 'imported' }, { id: 'existing', status: 'duplicate' }])
  expect(state.db.appointment.create).toHaveBeenCalledExactlyOnceWith({ data: expect.objectContaining({
    companyId: 4, professionalId: 7, especialistaId: 14, googleEventId: 'selected', googleImportedTitle: 'Avaliação',
  }) })
  await expect(importGoogleCalendarAppointments(5, preview.source, ['selected'], null)).rejects.toMatchObject({ status: 409 })
  await expect(importGoogleCalendarAppointments(4, preview.source, ['selected'], 15)).rejects.toMatchObject({ status: 400 })
})

it('rejects a booking collision and preserves Google events when an imported copy is edited or deleted', async () => {
  setupGoogleImport()
  const preview = await previewGoogleCalendarImport(4)
  state.db.appointment.findFirst.mockResolvedValueOnce({ id: 99 })
  await expect(importGoogleCalendarAppointments(4, preview.source, ['selected'], 14)).resolves.toEqual([
    { id: 'selected', status: 'failed', message: expect.stringContaining('ocupado') },
  ])
  expect(state.db.appointment.create).not.toHaveBeenCalled()
  state.db.appointment.findUnique.mockResolvedValue({ id: 20, companyId: 4, googleEventId: 'selected', googleImportSource: preview.source })
  state.fetch.mockClear()
  await expect(syncAppointmentToGoogle(20)).resolves.toBeNull()
  await expect(deleteAppointmentFromGoogle(20)).resolves.toBeNull()
  expect(state.fetch).not.toHaveBeenCalled()
})
