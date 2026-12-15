import { applyName, lookupName, parseChange, storeChange, usableName, type Scope } from './contact-identity.js'
import { integrationHttpClient } from './integration-http.js'
import { publicMediaClient } from './public-download.js'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { prisma } from '../prisma.js'
import { updateWhatsAppMessageStatus } from './whatsapp-messages.js'
import { getWhatsAppConnection } from './whatsapp-connections.js'
import { chooseSdrForCompany } from './sdr-routing.js'

type CompanyRef = {
  id: number
  ownerId: number | null
  name: string
  isActive?: boolean
  webhookToken?: string | null
  evolutionInstance?: string | null
  evolutionMode?: string | null
  evolutionApiUrl?: string | null
  apiKey?: string | null
}

type WhatsAppStatus = {
  status: 'CONNECTED' | 'DISCONNECTED' | 'NOT_CONFIGURED' | 'ERROR'
  qrcode?: string | null
  pairingCode?: string | null
  qrcodeStatus?: 'ready' | 'empty' | 'error'
  qrcodeEndpoint?: string | null
  qrcodeError?: string | null
  instance?: string | null
  evolutionMode?: 'managed' | 'custom'
  webhookUrl?: string | null
  webhookStatus?: 'configured' | 'error' | 'pending' | 'not_configured'
  webhookEndpoint?: string | null
  webhookError?: string | null
  diagnostics?: EvolutionDiagnostic | null
  message?: string
}

type EvolutionAttemptResult = {
  label: string
  method: string
  url: string
  status?: number
  ok: boolean
  response?: string
  error?: string
}

type EvolutionDiagnostic = {
  configured: boolean
  baseUrl?: string
  testedBaseUrls?: string[]
  instance?: string | null
  apiReachable: boolean
  apiKeyAccepted: boolean
  webhookUrl?: string | null
  webhookStatus: 'configured' | 'error' | 'pending' | 'not_configured'
  webhookEndpoint?: string | null
  message?: string
  attempts: EvolutionAttemptResult[]
}

type EvolutionRuntime = {
  mode: 'managed' | 'custom'
  baseUrl: string
  apiKey: string
  controlApiKey?: string
  instance: string
}

function trimTrailingSlash(value: string) {
  return value.replace(/\/+$/, '')
}

function getPublicAppUrl() {
  return (
    process.env.PUBLIC_APP_URL ||
    process.env.APP_URL ||
    process.env.FRONTEND_URL ||
    'https://sellclin.com'
  ).replace(/\/$/, '')
}

function getCandidateBaseUrls(baseUrl: string) {
  const normalized = trimTrailingSlash(baseUrl)
  const withoutManager = normalized.replace(/\/manager$/i, '')
  const candidates = withoutManager && withoutManager !== normalized
    ? [withoutManager, normalized]
    : [normalized]
  if (withoutManager && withoutManager !== normalized) candidates.push(withoutManager)
  return Array.from(new Set(candidates))
}

function isHtmlResponse(text: string) {
  const normalized = String(text || '').trim().toLowerCase()
  return normalized.startsWith('<!doctype') || normalized.startsWith('<html') || normalized.includes('<body')
}

function isCustomEvolutionConfigured(company: Pick<CompanyRef, 'evolutionApiUrl' | 'apiKey' | 'evolutionInstance'>) {
  return Boolean(company.evolutionApiUrl && company.apiKey && company.evolutionInstance)
}

function hasManagedEvolutionConfig() {
  return Boolean(process.env.EVOLUTION_CENTRAL_API_URL && process.env.EVOLUTION_CENTRAL_API_KEY)
}

function isUuidLike(value?: string | null) {
  return Boolean(value && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value))
}

function buildManagedEvolutionInstance(company: Pick<CompanyRef, 'id' | 'webhookToken'>) {
  const token = (company.webhookToken || String(company.id)).replace(/-/g, '').slice(0, 8)
  return `sellclin-company-${company.id}-${token}`
}

function getEvolutionMode(company: Pick<CompanyRef, 'evolutionMode' | 'evolutionApiUrl' | 'apiKey' | 'evolutionInstance'>): 'managed' | 'custom' {
  if (company.evolutionMode === 'managed') return 'managed'
  if (hasManagedEvolutionConfig()) return 'managed'
  if (isCustomEvolutionConfigured(company)) return 'custom'
  return 'custom'
}

function evolutionHeaders(apiKey: string, extraHeaders?: Record<string, string>) {
  return {
    'Content-Type': 'application/json',
    apikey: apiKey,
    ...(extraHeaders || {}),
  }
}

async function parseJson(response: Response) {
  return response.json().catch(() => ({}))
}

async function responseSnippet(response: Response) {
  const text = await response.text().catch(() => '')
  return text.slice(0, 220)
}

async function fetchEvolutionJson(
  url: string,
  apiKey: string,
  method: 'GET' | 'POST' | 'DELETE' = 'GET',
  body?: any,
  extraHeaders?: Record<string, string>
) {
  const response = await integrationHttpClient.fetch(url, {
    method,
    headers: evolutionHeaders(apiKey, extraHeaders),
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await response.text().catch(() => '')
  let data: any = {}
  try {
    data = text ? JSON.parse(text) : {}
  } catch {
    data = { raw: text }
  }

  return { response, data, text }
}

function isConnectedPayload(payload: any) {
  const state = payload?.instance?.state || payload?.state || payload?.connectionState || payload?.status || payload?.data?.status
  return payload?.data?.connected === true
    || payload?.connected === true
    || String(state || '').toLowerCase() === 'open'
    || String(state || '').toLowerCase() === 'connected'
}

function normalizeQrCode(value: any): string | null {
  if (!value || typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  if (trimmed.startsWith('data:image/')) return trimmed
  if (trimmed.startsWith('iVBOR') || trimmed.startsWith('/9j/') || trimmed.startsWith('PHN2Zy')) return trimmed
  if (trimmed.length > 500 && /^[A-Za-z0-9+/=]+$/.test(trimmed)) return trimmed
  return null
}

function extractQrCode(payload: any): string | null {
  return normalizeQrCode(
    payload?.base64 ||
    payload?.raw ||
    payload?.data?.qrcode ||
    payload?.data?.qrCode ||
    payload?.data?.base64 ||
    payload?.data?.code ||
    payload?.qrcode?.base64 ||
    payload?.qrcode?.code ||
    payload?.qrcode ||
    payload?.qrCode?.base64 ||
    payload?.qrCode?.code ||
    payload?.qrCode ||
    payload?.qr ||
    payload?.code
  )
}

function extractPairingCode(payload: any): string | null {
  const value =
    payload?.pairingCode ||
    payload?.pairing_code ||
    payload?.codePairing ||
    payload?.data?.PairingCode ||
    payload?.data?.pairingCode ||
    payload?.data?.pairing_code ||
    payload?.data?.code ||
    payload?.pairing?.code ||
    payload?.pairing?.pairingCode ||
    payload?.code ||
    null

  if (!value || typeof value !== 'string') return null
  const normalized = value.trim()
  if (!normalized || normalized.length > 40 || normalized.startsWith('data:image/')) return null
  return normalized
}

function getWebhookUrl(token?: string | null) {
  if (!token) return null
  return `${getPublicAppUrl()}/api/webhooks/evolution/${token}`
}

export function normalizePhone(raw: string): string {
  return String(raw || '').replace(/@.*$/, '').replace(/\D/g, '')
}

type WhatsAppPersistence = Pick<
  typeof prisma,
  'empresa' | 'usuario' | 'lead' | 'conversa' | 'mensagem' | 'leadActivity' | 'whatsAppWebhookEvent' | 'whatsAppContact'
>

type IncomingMediaType = 'image' | 'video' | 'audio' | 'document'

type MetaMediaAttachment = {
  mediaUrl: string
  mediaType: IncomingMediaType
  mimeType: string
  size: number
}

type MetaMediaResolver = (input: {
  companyId: number
  mediaId: string
  mediaType: IncomingMediaType
  declaredMimeType?: string | null
}) => Promise<MetaMediaAttachment>

const META_GRAPH_VERSION = String(process.env.META_GRAPH_VERSION || 'v19.0').replace(/^v?/, 'v')
const META_GRAPH_BASE_URL = `https://graph.facebook.com/${META_GRAPH_VERSION}`
const META_MEDIA_TYPES = new Map<string, { extension: string; mediaType: IncomingMediaType; maxBytes: number }>([
  ['application/pdf', { extension: 'pdf', mediaType: 'document', maxBytes: 16 * 1024 * 1024 }],
  ['image/jpeg', { extension: 'jpg', mediaType: 'image', maxBytes: 5 * 1024 * 1024 }],
  ['image/png', { extension: 'png', mediaType: 'image', maxBytes: 5 * 1024 * 1024 }],
  ['image/webp', { extension: 'webp', mediaType: 'image', maxBytes: 5 * 1024 * 1024 }],
  ['image/gif', { extension: 'gif', mediaType: 'image', maxBytes: 5 * 1024 * 1024 }],
  ['video/mp4', { extension: 'mp4', mediaType: 'video', maxBytes: 16 * 1024 * 1024 }],
  ['video/3gpp', { extension: '3gp', mediaType: 'video', maxBytes: 16 * 1024 * 1024 }],
  ['audio/aac', { extension: 'aac', mediaType: 'audio', maxBytes: 16 * 1024 * 1024 }],
  ['audio/amr', { extension: 'amr', mediaType: 'audio', maxBytes: 16 * 1024 * 1024 }],
  ['audio/mpeg', { extension: 'mp3', mediaType: 'audio', maxBytes: 16 * 1024 * 1024 }],
  ['audio/mp4', { extension: 'm4a', mediaType: 'audio', maxBytes: 16 * 1024 * 1024 }],
  ['audio/ogg', { extension: 'ogg', mediaType: 'audio', maxBytes: 16 * 1024 * 1024 }],
  ['audio/opus', { extension: 'opus', mediaType: 'audio', maxBytes: 16 * 1024 * 1024 }],
])

async function getMetaMediaAccessToken(companyId: number) {
  const [connection, company] = await Promise.all([
    getWhatsAppConnection(companyId),
    prisma.empresa.findUnique({ where: { id: companyId }, select: { metaToken: true } }),
  ])
  const accessToken = connection?.provider === 'meta' ? connection.accessToken : company?.metaToken
  if (!accessToken) throw new Error('Token da Meta indisponivel para baixar a midia recebida.')
  return accessToken
}

async function resolveMetaMedia(input: Parameters<MetaMediaResolver>[0]): Promise<MetaMediaAttachment> {
  const accessToken = await getMetaMediaAccessToken(input.companyId)
  const metadataResponse = await integrationHttpClient.fetch(`${META_GRAPH_BASE_URL}/${encodeURIComponent(input.mediaId)}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(15_000),
  })
  const metadataText = await metadataResponse.text()
  let metadata: any = null
  try { metadata = metadataText ? JSON.parse(metadataText) : null } catch { metadata = null }
  if (!metadataResponse.ok || !metadata?.url) {
    throw new Error(metadata?.error?.message || `Meta nao retornou a URL da midia (HTTP ${metadataResponse.status}).`)
  }

  const mediaResponse = await publicMediaClient.download(String(metadata.url), {
    headers: { Authorization: `Bearer ${accessToken}` },
    timeoutMs: 30_000,
    maxBytes: 16 * 1024 * 1024,
    allowedHosts: ['facebook.com', 'fbcdn.net', 'fbsbx.com'],
    httpsOnly: true,
  })

  const mimeType = String(
    mediaResponse.headers['content-type'] || metadata?.mime_type || input.declaredMimeType || '',
  ).split(';')[0].trim().toLowerCase()
  const mediaConfig = META_MEDIA_TYPES.get(mimeType)
  if (!mediaConfig || mediaConfig.mediaType !== input.mediaType) {
    throw new Error(`Formato de midia recebido nao suportado: ${mimeType || input.mediaType}.`)
  }

  const declaredSize = Number(mediaResponse.headers['content-length'] || metadata?.file_size || 0)
  if (declaredSize > mediaConfig.maxBytes) {
    throw new Error(`Midia recebida excede o limite de ${Math.floor(mediaConfig.maxBytes / 1024 / 1024)} MB.`)
  }

  const buffer = mediaResponse.buffer
  if (buffer.length > mediaConfig.maxBytes) {
    throw new Error(`Midia recebida excede o limite de ${Math.floor(mediaConfig.maxBytes / 1024 / 1024)} MB.`)
  }

  const relativeDirectory = path.posix.join('media', String(input.companyId))
  const uploadDirectory = path.join(process.cwd(), 'uploads', ...relativeDirectory.split('/'))
  const storedFilename = `${randomUUID()}.${mediaConfig.extension}`
  await fs.mkdir(uploadDirectory, { recursive: true })
  await fs.writeFile(path.join(uploadDirectory, storedFilename), buffer, { flag: 'wx' })

  const mediaUrl = `${getPublicAppUrl()}/uploads/${relativeDirectory}/${storedFilename}`
  console.info('[Webhook/Meta] Midia recebida salva', {
    companyId: input.companyId,
    mediaType: mediaConfig.mediaType,
    size: buffer.length,
  })
  return { mediaUrl, mediaType: mediaConfig.mediaType, mimeType, size: buffer.length }
}

function getMetaMediaDescriptor(message: any) {
  const requestedType = String(message?.type || '').toLowerCase()
  const mediaType: IncomingMediaType | null = requestedType === 'image'
    ? 'image'
    : requestedType === 'sticker'
      ? 'image'
    : requestedType === 'video'
      ? 'video'
      : requestedType === 'audio'
        ? 'audio'
        : requestedType === 'document' ? 'document' : null
  if (!mediaType) return null

  const media = requestedType === 'sticker' ? message?.sticker : message?.[mediaType]
  if (!media?.id) return null
  return {
    mediaId: String(media.id),
    mediaType,
    declaredMimeType: media.mime_type ? String(media.mime_type) : null,
    providerMediaType: requestedType,
  }
}

export async function findCompanyByInstance(instance: string) {
  const trimmed = instance.trim()
  return prisma.empresa.findFirst({
    where: {
      evolutionInstance: {
        equals: trimmed,
        mode: 'insensitive',
      },
      isActive: true,
    },
    select: { id: true, ownerId: true, name: true },
  })
}

export async function findCompanyByMetaPhoneId(
  phoneNumberId: string,
  db: WhatsAppPersistence = prisma,
) {
  const matches = await db.empresa.findMany({
    where: { metaPhoneNumberId: phoneNumberId, isActive: true },
    select: { id: true, ownerId: true, name: true, metaPhoneNumberId: true, metaWabaId: true },
    take: 2,
  })
  return matches.length === 1 ? matches[0] : null
}

async function ensureCompanyWhatsappToken(companyId: number) {
  const company = await prisma.empresa.findUnique({
    where: { id: companyId },
    select: {
      id: true,
      ownerId: true,
      name: true,
      webhookToken: true,
      evolutionInstance: true,
      evolutionMode: true,
      evolutionApiUrl: true,
      apiKey: true,
      isActive: true,
    },
  })

  if (!company) {
    throw new Error('Empresa nao encontrada.')
  }

  const mode = getEvolutionMode(company)
  const managedInstance = isUuidLike(company.evolutionInstance)
    ? company.evolutionInstance
    : buildManagedEvolutionInstance(company)
  const managedInstanceToken = company.apiKey || randomBytes(24).toString('hex')

  if (mode === 'managed') {
    return prisma.empresa.update({
      where: { id: companyId },
      data: {
        whatsappProvider: 'evolution',
        evolutionMode: 'managed',
        evolutionInstance: managedInstance,
        apiKey: managedInstanceToken,
      },
      select: {
        id: true,
        ownerId: true,
        name: true,
        webhookToken: true,
        evolutionInstance: true,
        evolutionMode: true,
        evolutionApiUrl: true,
        apiKey: true,
        isActive: true,
      },
    })
  }

  return company
}

function getEvolutionRuntime(company: CompanyRef): EvolutionRuntime {
  const mode = getEvolutionMode(company)
  const instance = mode === 'managed'
    ? (isUuidLike(company.evolutionInstance) ? company.evolutionInstance : buildManagedEvolutionInstance(company))
    : company.evolutionInstance

  if (mode === 'managed') {
    const baseUrl = process.env.EVOLUTION_CENTRAL_API_URL
    const controlApiKey = process.env.EVOLUTION_CENTRAL_API_KEY
    const instanceApiKey = company.apiKey || controlApiKey
    if (!baseUrl || !controlApiKey || !instance || !instanceApiKey) {
      throw new Error('Evolution central nao configurada. Defina EVOLUTION_CENTRAL_API_URL e EVOLUTION_CENTRAL_API_KEY no ambiente da VPS.')
    }

    return {
      mode,
      baseUrl: trimTrailingSlash(baseUrl),
      apiKey: instanceApiKey,
      controlApiKey,
      instance,
    }
  }

  if (!isCustomEvolutionConfigured(company) || !instance || !company.evolutionApiUrl || !company.apiKey) {
    throw new Error('Evolution propria nao configurada. Informe URL da Evolution, API key e nome da instancia.')
  }

  return {
    mode,
    baseUrl: trimTrailingSlash(company.evolutionApiUrl),
    apiKey: company.apiKey,
    instance,
  }
}

async function createEvolutionInstanceIfNeeded(runtime: EvolutionRuntime) {
  return createEvolutionInstance(
    { baseUrl: runtime.baseUrl, apiKey: runtime.controlApiKey || runtime.apiKey },
    runtime.instance,
    runtime.apiKey
  )
}

async function ensureEvolutionInstanceReady(company: CompanyRef, runtime: EvolutionRuntime) {
  if (runtime.mode === 'managed' && isUuidLike(runtime.instance)) {
    return {
      ok: true,
      alreadyExists: true,
      data: null,
      endpoint: null,
      instanceId: runtime.instance,
      instanceName: company.name,
      instanceToken: runtime.apiKey,
    }
  }

  const result = await createEvolutionInstanceIfNeeded(runtime)
  if (runtime.mode === 'managed' && result.instanceId && result.instanceId !== runtime.instance) {
    const instanceToken = result.instanceToken || runtime.apiKey
    await prisma.empresa.update({
      where: { id: company.id },
      data: {
        evolutionInstance: result.instanceId,
        apiKey: instanceToken,
      },
    })
    company.evolutionInstance = result.instanceId
    company.apiKey = instanceToken
    runtime.instance = result.instanceId
    runtime.apiKey = instanceToken
  }

  return result
}

function extractEvolutionInstanceInfo(data: any, fallbackToken?: string) {
  const payload = data?.data || data || {}
  return {
    id: typeof payload.id === 'string' ? payload.id : null,
    name: typeof payload.name === 'string' ? payload.name : null,
    token: typeof payload.token === 'string' ? payload.token : fallbackToken || null,
  }
}

async function createEvolutionInstance(
  config: { baseUrl: string; apiKey: string },
  instance: string,
  instanceToken?: string,
  attempts: EvolutionAttemptResult[] = []
) {
  const candidates = getCandidateBaseUrls(config.baseUrl).flatMap((baseUrl) => [
    {
      label: 'go instance create',
      url: `${baseUrl}/instance/create`,
      body: { name: instance, token: instanceToken },
    },
    {
      label: 'instance create baileys',
      url: `${baseUrl}/instance/create`,
      body: { instanceName: instance, qrcode: true, integration: 'WHATSAPP-BAILEYS' },
    },
    {
      label: 'instance create default',
      url: `${baseUrl}/instance/create`,
      body: { instanceName: instance, qrcode: true },
    },
  ])

  for (const candidate of candidates) {
    try {
      const { response, data, text } = await fetchEvolutionJson(candidate.url, config.apiKey, 'POST', candidate.body)
      const errorText = JSON.stringify(data).toLowerCase()
      attempts.push({
        label: candidate.label,
        method: 'POST',
        url: candidate.url,
        status: response.status,
        ok: response.ok && !isHtmlResponse(text),
        response: text.slice(0, 220),
      })

      if ((response.ok && !isHtmlResponse(text)) || response.status === 409 || errorText.includes('already') || errorText.includes('existe')) {
        const instanceInfo = extractEvolutionInstanceInfo(data, instanceToken)
        return {
          ok: response.ok && !isHtmlResponse(text),
          alreadyExists: response.status === 409 || errorText.includes('already') || errorText.includes('existe'),
          data,
          endpoint: candidate.url,
          instanceId: instanceInfo.id,
          instanceName: instanceInfo.name,
          instanceToken: instanceInfo.token,
        }
      }
    } catch (error: any) {
      attempts.push({ label: candidate.label, method: 'POST', url: candidate.url, ok: false, error: error.message })
    }
  }

  return { ok: false, alreadyExists: false, data: null, endpoint: null }
}

export async function setupEvolutionWebhookForCompany(company: CompanyRef) {
  const runtime = getEvolutionRuntime(company)
  const instance = runtime.instance
  const webhookUrl = getWebhookUrl(company.webhookToken)
  if (!instance || !webhookUrl) {
    throw new Error('Instancia ou webhook token ausente para configurar webhook.')
  }

  const result = await tryConfigureEvolutionWebhook(
    { baseUrl: runtime.baseUrl, apiKey: runtime.controlApiKey || runtime.apiKey },
    instance,
    webhookUrl
  )
  if (result.ok) {
    return { webhookUrl, endpoint: result.endpoint }
  }

  throw new Error(formatWebhookFailure(result.attempts))
}

function buildWebhookAttempts(baseUrl: string, instance: string, webhookUrl: string) {
  const events = ['MESSAGES_UPSERT']
  const webhookObject = {
    webhook: {
      enabled: true,
      url: webhookUrl,
      webhook_by_events: true,
      webhookByEvents: true,
      events,
    },
  }
  const flatSnake = { url: webhookUrl, enabled: true, webhook_by_events: true, events }
  const flatCamel = { url: webhookUrl, enabled: true, webhookByEvents: true, events }

  return [
    {
      label: 'go instance connect webhook',
      url: `${baseUrl}/instance/connect`,
      body: { webhookUrl, subscribe: ['ALL'], immediate: true },
      headers: { instanceId: instance },
    },
    { label: 'v2 webhook/set object', url: `${baseUrl}/webhook/set/${instance}`, body: webhookObject },
    { label: 'v2 webhook/set snake', url: `${baseUrl}/webhook/set/${instance}`, body: flatSnake },
    { label: 'v2 webhook/set camel', url: `${baseUrl}/webhook/set/${instance}`, body: flatCamel },
    { label: 'legacy webhook/manage', url: `${baseUrl}/webhook/manage/${instance}`, body: flatCamel },
    { label: 'legacy webhook/instance', url: `${baseUrl}/webhook/instance/${instance}`, body: flatSnake },
  ]
}

async function tryConfigureEvolutionWebhook(
  config: { baseUrl: string; apiKey: string },
  instance: string,
  webhookUrl: string
): Promise<{ ok: true; endpoint: string; attempts: EvolutionAttemptResult[] } | { ok: false; attempts: EvolutionAttemptResult[] }> {
  const attempts: EvolutionAttemptResult[] = []
  const candidates = getCandidateBaseUrls(config.baseUrl).flatMap((baseUrl) =>
    buildWebhookAttempts(baseUrl, instance, webhookUrl)
  )

  for (const attempt of candidates) {
    try {
      const response = await integrationHttpClient.fetch(attempt.url, {
        method: 'POST',
        headers: evolutionHeaders(config.apiKey, attempt.headers),
        body: JSON.stringify(attempt.body),
      })
      const body = await responseSnippet(response)
      const result: EvolutionAttemptResult = {
        label: attempt.label,
        method: 'POST',
        url: attempt.url,
        status: response.status,
        ok: response.ok,
        response: body,
      }
      attempts.push(result)

      if (response.ok) {
        return { ok: true, endpoint: attempt.url, attempts }
      }
    } catch (error: any) {
      attempts.push({
        label: attempt.label,
        method: 'POST',
        url: attempt.url,
        ok: false,
        error: error.message,
      })
    }
  }

  return { ok: false, attempts }
}

function formatWebhookFailure(attempts: EvolutionAttemptResult[]) {
  const last = attempts[attempts.length - 1]
  const notFoundCount = attempts.filter((attempt) => attempt.status === 404).length
  const hint = notFoundCount === attempts.length
    ? 'A Evolution respondeu 404 para todos os endpoints de webhook. Verifique se a URL da Evolution aponta para a raiz da API, sem /manager, ou se a versao da Evolution usa outro endpoint.'
    : 'Verifique URL, API key e permissao de webhook da Evolution.'
  const detail = last
    ? `HTTP ${last.status || 'sem resposta'}`
    : 'nenhum endpoint testado'
  return `Webhook nao configurado. ${hint} Ultima tentativa: ${detail}`
}

async function probeEvolutionApi(config: { baseUrl: string; apiKey: string }, instance?: string | null) {
  const attempts: EvolutionAttemptResult[] = []
  for (const baseUrl of getCandidateBaseUrls(config.baseUrl)) {
    const urls = [
      { url: `${baseUrl}/instance/all`, headers: undefined },
      instance ? { url: `${baseUrl}/instance/status`, headers: { instanceId: instance } } : null,
      `${baseUrl}/instance/fetchInstances`,
      instance ? { url: `${baseUrl}/instance/connectionState/${instance}`, headers: undefined } : null,
    ].filter(Boolean) as string[]

    for (const candidate of urls as any[]) {
      const url = typeof candidate === 'string' ? candidate : candidate.url
      const extraHeaders = typeof candidate === 'string' ? undefined : candidate.headers
      try {
        const response = await integrationHttpClient.fetch(url, { method: 'GET', headers: evolutionHeaders(config.apiKey, extraHeaders) })
        const body = await responseSnippet(response)
        const result = {
          label: 'api probe',
          method: 'GET',
          url,
          status: response.status,
          ok: response.ok && !isHtmlResponse(body),
          response: body,
        }
        attempts.push(result)
        if (response.ok && !isHtmlResponse(body)) return { ok: true, baseUrl, attempts }
      } catch (error: any) {
        attempts.push({ label: 'api probe', method: 'GET', url, ok: false, error: error.message })
      }
    }
  }
  return { ok: false, baseUrl: getCandidateBaseUrls(config.baseUrl)[0], attempts }
}

async function getEvolutionConnectionState(config: { baseUrl: string; apiKey: string }, instance: string) {
  const attempts: EvolutionAttemptResult[] = []

  for (const baseUrl of getCandidateBaseUrls(config.baseUrl)) {
    const candidates = [
      { url: `${baseUrl}/instance/status`, headers: { instanceId: instance } },
      { url: `${baseUrl}/instance/connectionState/${instance}`, headers: undefined },
    ]
    for (const candidate of candidates) {
    try {
      const { response, data, text } = await fetchEvolutionJson(candidate.url, config.apiKey, 'GET', undefined, candidate.headers)
      attempts.push({
        label: 'connection state',
        method: 'GET',
        url: candidate.url,
        status: response.status,
        ok: response.ok,
        response: text.slice(0, 220),
      })

      if (response.ok && isConnectedPayload(data)) {
        return { connected: true, endpoint: candidate.url, attempts }
      }
    } catch (error: any) {
      attempts.push({ label: 'connection state', method: 'GET', url: candidate.url, ok: false, error: error.message })
    }
    }
  }

  return { connected: false, endpoint: null, attempts }
}

async function requestEvolutionQrCode(config: { baseUrl: string; apiKey: string }, instance: string, allowRecreate = false) {
  const attempts: EvolutionAttemptResult[] = []
  let lastOkEndpoint: string | null = null

  for (const baseUrl of getCandidateBaseUrls(config.baseUrl)) {
    const encodedInstance = encodeURIComponent(instance)
    const candidates = [
      { method: 'GET' as const, url: `${baseUrl}/instance/qr`, headers: { instanceId: instance } },
      { method: 'GET' as const, url: `${baseUrl}/instance/qr/${encodedInstance}` },
      { method: 'GET' as const, url: `${baseUrl}/instance/qr?instance=${encodedInstance}` },
      { method: 'GET' as const, url: `${baseUrl}/instance/qr?instanceName=${encodedInstance}` },
      { method: 'POST' as const, url: `${baseUrl}/instance/qr`, body: { instanceName: instance } },
      { method: 'POST' as const, url: `${baseUrl}/instance/qr`, body: { instance } },
      { method: 'GET' as const, url: `${baseUrl}/instance/connect/${instance}` },
      { method: 'POST' as const, url: `${baseUrl}/instance/connect/${instance}` },
    ]

    for (const candidate of candidates) {
      try {
        const { response, data, text } = await fetchEvolutionJson(candidate.url, config.apiKey, candidate.method, candidate.body, candidate.headers)
        const qrcode = extractQrCode(data)
        const pairingCode = extractPairingCode(data)
        attempts.push({
          label: 'qrcode connect',
          method: candidate.method,
          url: candidate.url,
          status: response.status,
          ok: response.ok,
          response: text.slice(0, 220),
        })
        if (response.ok) lastOkEndpoint = candidate.url

        if (response.ok && isConnectedPayload(data)) {
          return { connected: true, qrcode: null, pairingCode: null, endpoint: candidate.url, attempts }
        }

        if (response.ok && (qrcode || pairingCode)) {
          return { connected: false, qrcode, pairingCode, endpoint: candidate.url, attempts }
        }
      } catch (error: any) {
        attempts.push({ label: 'qrcode connect', method: candidate.method, url: candidate.url, ok: false, error: error.message })
      }
    }
  }

  if (allowRecreate) {
    const recreated = await recreateEvolutionInstanceForQr(config, instance, attempts)
    if (recreated.qrcode || recreated.pairingCode || recreated.connected) {
      return recreated
    }

    return { connected: false, qrcode: null, pairingCode: null, endpoint: recreated.endpoint || lastOkEndpoint, attempts }
  }

  return { connected: false, qrcode: null, pairingCode: null, endpoint: lastOkEndpoint, attempts }
}

async function requestEvolutionPairingCode(config: { baseUrl: string; apiKey: string }, instance: string, phone: string) {
  const attempts: EvolutionAttemptResult[] = []
  const number = normalizePhone(phone)
  let lastOkEndpoint: string | null = null

  for (const baseUrl of getCandidateBaseUrls(config.baseUrl)) {
    const encodedNumber = encodeURIComponent(number)
    const candidates = [
      { method: 'POST' as const, url: `${baseUrl}/instance/connect`, body: { webhookUrl: undefined, subscribe: ['ALL'], immediate: true, phone: number }, headers: { instanceId: instance } },
      { method: 'POST' as const, url: `${baseUrl}/instance/pair`, body: { phone: number, subscribe: ['ALL'] }, headers: { instanceId: instance } },
      { method: 'POST' as const, url: `${baseUrl}/instance/pair`, body: { instanceName: instance, number } },
      { method: 'POST' as const, url: `${baseUrl}/instance/pair`, body: { instanceName: instance, phoneNumber: number } },
      { method: 'POST' as const, url: `${baseUrl}/instance/pair`, body: { instanceName: instance, phone: number } },
      { method: 'POST' as const, url: `${baseUrl}/instance/pair`, body: { instance, number } },
      { method: 'POST' as const, url: `${baseUrl}/instance/pair`, body: { instance, phoneNumber: number } },
      { method: 'POST' as const, url: `${baseUrl}/instance/pair`, body: { instance, phone: number } },
      { method: 'GET' as const, url: `${baseUrl}/instance/connect/${instance}?number=${encodedNumber}` },
      { method: 'GET' as const, url: `${baseUrl}/instance/connect/${instance}?phoneNumber=${encodedNumber}` },
      { method: 'GET' as const, url: `${baseUrl}/instance/connect/${instance}?phone=${encodedNumber}` },
      { method: 'POST' as const, url: `${baseUrl}/instance/connect/${instance}`, body: { number } },
      { method: 'POST' as const, url: `${baseUrl}/instance/connect/${instance}`, body: { phoneNumber: number } },
      { method: 'POST' as const, url: `${baseUrl}/instance/connect/${instance}`, body: { phone: number } },
      { method: 'POST' as const, url: `${baseUrl}/instance/connect/${instance}`, body: { number, pairingCode: true, qrcode: false } },
    ]

    for (const candidate of candidates) {
      try {
        const { response, data, text } = await fetchEvolutionJson(candidate.url, config.apiKey, candidate.method, candidate.body, candidate.headers)
        const pairingCode = extractPairingCode(data)
        const qrcode = extractQrCode(data)
        attempts.push({
          label: 'pairing code connect',
          method: candidate.method,
          url: candidate.url,
          status: response.status,
          ok: response.ok,
          response: text.slice(0, 220),
        })
        if (response.ok) lastOkEndpoint = candidate.url

        if (response.ok && isConnectedPayload(data)) {
          return { connected: true, qrcode: null, pairingCode: null, endpoint: candidate.url, attempts }
        }

        if (response.ok && (pairingCode || qrcode)) {
          return { connected: false, qrcode, pairingCode, endpoint: candidate.url, attempts }
        }
      } catch (error: any) {
        attempts.push({ label: 'pairing code connect', method: candidate.method, url: candidate.url, ok: false, error: error.message })
      }
    }
  }

  return { connected: false, qrcode: null, pairingCode: null, endpoint: lastOkEndpoint, attempts }
}

async function recreateEvolutionInstanceForQr(config: { baseUrl: string; apiKey: string }, instance: string, attempts: EvolutionAttemptResult[]) {
  for (const baseUrl of getCandidateBaseUrls(config.baseUrl)) {
    const cleanup = [
      { method: 'DELETE' as const, label: 'instance logout', url: `${baseUrl}/instance/logout/${instance}` },
      { method: 'DELETE' as const, label: 'instance delete', url: `${baseUrl}/instance/delete/${instance}` },
    ]

    for (const candidate of cleanup) {
      try {
        const { response, text } = await fetchEvolutionJson(candidate.url, config.apiKey, candidate.method)
        attempts.push({
          label: candidate.label,
          method: candidate.method,
          url: candidate.url,
          status: response.status,
          ok: response.ok,
          response: text.slice(0, 220),
        })
      } catch (error: any) {
        attempts.push({ label: candidate.label, method: candidate.method, url: candidate.url, ok: false, error: error.message })
      }
    }
  }

  const created = await createEvolutionInstance(config, instance, undefined, attempts)
  const qrcode = extractQrCode(created.data)
  const pairingCode = extractPairingCode(created.data)

  if (created.data && isConnectedPayload(created.data)) {
    return { connected: true, qrcode: null, pairingCode: null, endpoint: created.endpoint, attempts }
  }

  if (qrcode || pairingCode) {
    return { connected: false, qrcode, pairingCode, endpoint: created.endpoint, attempts }
  }

  for (const baseUrl of getCandidateBaseUrls(config.baseUrl)) {
    const url = `${baseUrl}/instance/connect/${instance}`
    try {
      const { response, data, text } = await fetchEvolutionJson(url, config.apiKey)
      const connectQr = extractQrCode(data)
      const connectPairingCode = extractPairingCode(data)
      attempts.push({
        label: 'qrcode after recreate',
        method: 'GET',
        url,
        status: response.status,
        ok: response.ok,
        response: text.slice(0, 220),
      })

      if (response.ok && isConnectedPayload(data)) {
        return { connected: true, qrcode: null, pairingCode: null, endpoint: url, attempts }
      }

      if (response.ok && (connectQr || connectPairingCode)) {
        return { connected: false, qrcode: connectQr, pairingCode: connectPairingCode, endpoint: url, attempts }
      }
    } catch (error: any) {
      attempts.push({ label: 'qrcode after recreate', method: 'GET', url, ok: false, error: error.message })
    }
  }

  return { connected: false, qrcode: null, pairingCode: null, endpoint: created.endpoint, attempts }
}

function formatQrFailure(attempts: EvolutionAttemptResult[]) {
  const last = attempts[attempts.length - 1]
  const okWithoutQr = attempts.some((attempt) => attempt.ok)
  if (okWithoutQr) {
    return 'A Evolution respondeu, mas nao retornou QR Code. Tente reiniciar a instancia e gerar novamente.'
  }

  if (!last) {
    return 'Nenhum endpoint de QR Code foi testado.'
  }

  return `Nao foi possivel gerar QR Code. Ultima tentativa: ${last.url} HTTP ${last.status || 'sem resposta'}: ${last.response || last.error || 'sem detalhes'}`
}

export async function diagnoseCentralEvolution(companyId: number): Promise<EvolutionDiagnostic> {
  const company = await ensureCompanyWhatsappToken(companyId)
  let runtime: EvolutionRuntime

  try {
    runtime = getEvolutionRuntime(company)
  } catch (error: any) {
    return {
      configured: false,
      apiReachable: false,
      apiKeyAccepted: false,
      webhookStatus: 'not_configured',
      instance: company.evolutionInstance,
      message: error.message || 'Evolution propria nao configurada.',
      attempts: [],
    }
  }

  const config = { baseUrl: runtime.baseUrl, apiKey: runtime.controlApiKey || runtime.apiKey }
  const instance = runtime.instance
  const webhookUrl = getWebhookUrl(company.webhookToken)
  const probe = await probeEvolutionApi(config, instance)
  let webhookResult: Awaited<ReturnType<typeof tryConfigureEvolutionWebhook>> | null = null

  if (webhookUrl) {
    webhookResult = await tryConfigureEvolutionWebhook(config, instance, webhookUrl)
  }

  const attempts = [...probe.attempts, ...(webhookResult?.attempts || [])]
  return {
    configured: true,
    baseUrl: config.baseUrl,
    testedBaseUrls: getCandidateBaseUrls(config.baseUrl),
    instance,
    apiReachable: probe.attempts.some((attempt) => attempt.status !== undefined),
    apiKeyAccepted: probe.ok,
    webhookUrl,
    webhookStatus: webhookResult?.ok ? 'configured' : 'error',
    webhookEndpoint: webhookResult?.ok ? webhookResult.endpoint : null,
    message: webhookResult?.ok
      ? 'Evolution respondeu e webhook foi configurado.'
      : formatWebhookFailure(webhookResult?.attempts || []),
    attempts,
  }
}

export async function getCentralWhatsappStatus(companyId: number): Promise<WhatsAppStatus> {
  const company = await ensureCompanyWhatsappToken(companyId)
  let runtime: EvolutionRuntime
  try {
    runtime = getEvolutionRuntime(company)
  } catch (error: any) {
    return {
      status: 'NOT_CONFIGURED',
      evolutionMode: getEvolutionMode(company),
      instance: company.evolutionInstance,
      webhookStatus: 'not_configured',
      message: error.message,
    }
  }

  const config = { baseUrl: runtime.baseUrl, apiKey: runtime.controlApiKey || runtime.apiKey }
  let instance = runtime.instance
  const webhookUrl = getWebhookUrl(company.webhookToken)
  let webhookStatus: WhatsAppStatus['webhookStatus'] = webhookUrl ? 'pending' : 'not_configured'
  let webhookEndpoint: string | null = null
  let webhookError: string | null = null

  try {
    await ensureEvolutionInstanceReady(company, runtime)
    instance = runtime.instance
    const webhook = await setupEvolutionWebhookForCompany(company)
    webhookStatus = 'configured'
    webhookEndpoint = webhook.endpoint
  } catch (error) {
    console.warn('[WhatsApp] Falha ao preparar instancia/webhook:', error)
    webhookStatus = 'error'
    webhookError = error instanceof Error ? error.message : 'Webhook nao configurado.'
  }

  const state = await getEvolutionConnectionState(config, instance)
  if (state.connected) {
    return {
      status: 'CONNECTED',
      instance,
      evolutionMode: runtime.mode,
      webhookUrl,
      webhookStatus,
      webhookEndpoint,
      webhookError,
      message: 'WhatsApp conectado na instancia Evolution.',
    }
  }

  return {
    status: 'DISCONNECTED',
    instance,
    evolutionMode: runtime.mode,
    webhookUrl,
    webhookStatus,
    webhookEndpoint,
    webhookError,
    message: runtime.mode === 'managed'
      ? 'WhatsApp ainda nao conectado. Gere o QR Code ou use o codigo de pareamento pelo telefone.'
      : 'WhatsApp ainda nao conectado na Evolution. Conecte o numero pelo painel da sua Evolution e atualize o status no SellClin.',
  }
}

export async function startCentralWhatsappConnection(companyId: number) {
  const company = await ensureCompanyWhatsappToken(companyId)
  const runtime = getEvolutionRuntime(company)
  const webhookUrl = getWebhookUrl(company.webhookToken)
  let webhookStatus: WhatsAppStatus['webhookStatus'] = webhookUrl ? 'pending' : 'not_configured'
  let webhookEndpoint: string | null = null
  let webhookError: string | null = null

  await ensureEvolutionInstanceReady(company, runtime)
  try {
    const webhook = await setupEvolutionWebhookForCompany(company)
    webhookStatus = 'configured'
    webhookEndpoint = webhook.endpoint
  } catch (error) {
    console.warn('[WhatsApp Connect] Webhook nao configurado:', error)
    webhookStatus = 'error'
    webhookError = error instanceof Error ? error.message : 'Webhook nao configurado.'
  }

  const config = { baseUrl: runtime.baseUrl, apiKey: runtime.controlApiKey || runtime.apiKey }
  const qr = await requestEvolutionQrCode(config, runtime.instance, true)
  if (qr.connected) {
    return {
      status: 'CONNECTED',
      instance: runtime.instance,
      evolutionMode: runtime.mode,
      webhookUrl,
      webhookStatus,
      webhookEndpoint,
      webhookError,
      message: 'WhatsApp conectado na instancia Evolution.',
    } satisfies WhatsAppStatus
  }

  return {
    status: 'DISCONNECTED',
    qrcode: qr.qrcode,
    pairingCode: qr.pairingCode,
    qrcodeStatus: qr.qrcode || qr.pairingCode ? 'ready' : 'empty',
    qrcodeEndpoint: qr.endpoint,
    qrcodeError: qr.qrcode || qr.pairingCode ? null : formatQrFailure(qr.attempts),
    instance: runtime.instance,
    evolutionMode: runtime.mode,
    webhookUrl,
    webhookStatus,
    webhookEndpoint,
    webhookError,
    message: qr.qrcode || qr.pairingCode
      ? 'Escaneie o QR Code ou use o codigo de pareamento para conectar o WhatsApp.'
      : 'A Evolution respondeu, mas nao retornou QR Code.',
  } satisfies WhatsAppStatus
}

export async function startCentralWhatsappPairingCode(companyId: number, phone: string) {
  const normalizedPhone = normalizePhone(phone)
  if (normalizedPhone.length < 10) {
    throw new Error('Informe um telefone com DDI e DDD para gerar o codigo de pareamento.')
  }

  const company = await ensureCompanyWhatsappToken(companyId)
  const runtime = getEvolutionRuntime(company)
  const webhookUrl = getWebhookUrl(company.webhookToken)
  let webhookStatus: WhatsAppStatus['webhookStatus'] = webhookUrl ? 'pending' : 'not_configured'
  let webhookEndpoint: string | null = null
  let webhookError: string | null = null

  await ensureEvolutionInstanceReady(company, runtime)
  try {
    const webhook = await setupEvolutionWebhookForCompany(company)
    webhookStatus = 'configured'
    webhookEndpoint = webhook.endpoint
  } catch (error) {
    console.warn('[WhatsApp Pairing] Webhook nao configurado:', error)
    webhookStatus = 'error'
    webhookError = error instanceof Error ? error.message : 'Webhook nao configurado.'
  }

  const config = { baseUrl: runtime.baseUrl, apiKey: runtime.controlApiKey || runtime.apiKey }
  const pairing = await requestEvolutionPairingCode(config, runtime.instance, normalizedPhone)
  if (pairing.connected) {
    return {
      status: 'CONNECTED',
      instance: runtime.instance,
      evolutionMode: runtime.mode,
      webhookUrl,
      webhookStatus,
      webhookEndpoint,
      webhookError,
      message: 'WhatsApp conectado na instancia Evolution.',
    } satisfies WhatsAppStatus
  }

  return {
    status: 'DISCONNECTED',
    qrcode: pairing.qrcode,
    pairingCode: pairing.pairingCode,
    qrcodeStatus: pairing.qrcode || pairing.pairingCode ? 'ready' : 'empty',
    qrcodeEndpoint: pairing.endpoint,
    qrcodeError: pairing.qrcode || pairing.pairingCode ? null : formatQrFailure(pairing.attempts),
    instance: runtime.instance,
    evolutionMode: runtime.mode,
    webhookUrl,
    webhookStatus,
    webhookEndpoint,
    webhookError,
    message: pairing.pairingCode
      ? 'Use o codigo de pareamento no WhatsApp para conectar este numero.'
      : pairing.qrcode
        ? 'A Evolution retornou QR Code como alternativa ao codigo de pareamento.'
        : 'A Evolution nao retornou codigo de pareamento.',
  } satisfies WhatsAppStatus
}

export async function getCentralEvolutionRuntime(companyId: number) {
  const company = await ensureCompanyWhatsappToken(companyId)
  const runtime = getEvolutionRuntime(company)
  const config = { baseUrl: runtime.baseUrl, apiKey: runtime.controlApiKey || runtime.apiKey }
  await ensureEvolutionInstanceReady(company, runtime)
  const probe = await probeEvolutionApi(config, runtime.instance)

  return {
    mode: runtime.mode,
    baseUrl: probe.ok ? probe.baseUrl : getCandidateBaseUrls(config.baseUrl)[0],
    apiKey: config.apiKey,
    instance: runtime.instance,
  }
}

export async function restartCentralWhatsapp(companyId: number) {
  const company = await ensureCompanyWhatsappToken(companyId)
  const runtime = getEvolutionRuntime(company)
  const config = { baseUrl: runtime.baseUrl, apiKey: runtime.controlApiKey || runtime.apiKey }

  let lastError = 'Erro ao reiniciar instancia Evolution.'
  for (const baseUrl of getCandidateBaseUrls(config.baseUrl)) {
    const candidates = [
      { url: `${baseUrl}/instance/restart`, headers: { instanceId: runtime.instance } },
      { url: `${baseUrl}/instance/restart/${runtime.instance}`, headers: undefined },
    ]
    for (const candidate of candidates) {
      const { response, data, text } = await fetchEvolutionJson(candidate.url, config.apiKey, 'POST', undefined, candidate.headers)
      if (response.ok) return data
      lastError = data?.message || data?.error || `HTTP ${response.status}: ${text.slice(0, 180)}`
    }
  }

  throw new Error(lastError)
}

export async function disconnectCentralWhatsapp(companyId: number) {
  const company = await ensureCompanyWhatsappToken(companyId)
  const runtime = getEvolutionRuntime(company)
  const config = { baseUrl: runtime.baseUrl, apiKey: runtime.controlApiKey || runtime.apiKey }

  let lastError = 'Erro ao desconectar WhatsApp.'
  for (const baseUrl of getCandidateBaseUrls(config.baseUrl)) {
    const candidates = [
      { url: `${baseUrl}/instance/logout`, headers: { instanceId: runtime.instance } },
      { url: `${baseUrl}/instance/logout/${runtime.instance}`, headers: undefined },
    ]
    for (const candidate of candidates) {
      const { response, data, text } = await fetchEvolutionJson(candidate.url, config.apiKey, 'DELETE', undefined, candidate.headers)
      if (response.ok) return data
      lastError = data?.message || data?.error || `HTTP ${response.status}: ${text.slice(0, 180)}`
    }
  }

  throw new Error(lastError)
}

type PersistWhatsAppMessageOptions = {
  companyId: number
  ownerId: number | null
  phone: string
  pushName: string
  messageText: string
  rawPayload: any
  origin: string
  providerMessageId?: string | null
  mediaUrl?: string | null
  mediaType?: IncomingMediaType | null
  providerMediaType?: string | null
  messageAt?: Date | null
  avatarUrl?: string | null
  contactScope?: Scope
  deferActivity?: boolean
}

async function persistWhatsAppMessage(
  opts: PersistWhatsAppMessageOptions,
  sender: 'cliente' | 'profissional',
  db: WhatsAppPersistence = prisma,
) {
  const {
    companyId, ownerId, phone, pushName, messageText, rawPayload, origin, providerMessageId, mediaUrl, mediaType,
    providerMediaType, messageAt, avatarUrl,
  } = opts
  const isIncoming = sender === 'cliente'
  // Outgoing echoes may carry the clinic's sender name instead of the contact.
  const incomingName = isIncoming && typeof pushName === 'string' ? pushName.trim().replace(/\s+/g, ' ') : ''
  const occurredAt = messageAt || new Date()
  let scope = opts.contactScope
  if (!scope && origin === 'Campanha WhatsApp Meta') {
    const clinic = await db.empresa.findUnique({ where: { id: companyId }, select: { metaPhoneNumberId: true, metaWabaId: true } })
    if (clinic?.metaPhoneNumberId && clinic.metaWabaId) scope = { companyId, phoneNumberId: clinic.metaPhoneNumberId, wabaId: clinic.metaWabaId }
  }
  const directory = scope && scope.companyId === companyId && db.whatsAppContact
    ? await lookupName(db, scope, phone, isIncoming && typeof rawPayload?.from_user_id === 'string' ? rawPayload.from_user_id : undefined) : null
  const contactName = directory?.name || usableName(incomingName)
  const identity = directory || (contactName ? { source: 'profile' as const, at: +occurredAt, name: contactName } : null)

  if (!ownerId) {
    console.warn(`[Webhook] Empresa #${companyId} sem ownerId. Ignorando.`)
    return { action: 'ignored', reason: 'no_owner' }
  }

  let lead = await db.lead.findFirst({
    where: { phone, companyId },
  })

  let action: 'created' | 'existing' | 'duplicate_message' = 'existing'

  if (!lead) {
    const sdrId = isIncoming ? await chooseSdrForCompany(db, companyId) : null
    lead = await db.lead.create({
      data: {
        professionalId: ownerId,
        companyId,
        sdrId,
        name: contactName || 'Contato WhatsApp',
        ...(identity ? { contactIdentity: identity } : {}),
        phone,
        avatar: avatarUrl || null,
        status: 'prospect_lead',
        origin,
        notes: messageText ? `Primeira mensagem: ${messageText}` : null,
        tags: ['whatsapp-auto'],
        isScheduled: false,
        value: 0,
      },
    })

    action = 'created'
  }

  if (action === 'existing' && identity && lead.tags?.includes('whatsapp-auto')) {
    if (await applyName(db, lead, identity, true)) lead = { ...lead, name: contactName }
  }

  let conversa = await db.conversa.findFirst({
    where: { phone, companyId },
  })

  // Existing contacts may predate automatic routing. Route them when a new inbound
  // message arrives, unless a manager has already assigned the conversation manually.
  if (isIncoming && action === 'existing' && !lead.sdrId && !conversa?.assignedUserId && !conversa?.assignedProfessionalId) {
    const sdrId = await chooseSdrForCompany(db, companyId)
    if (sdrId) {
      lead = await db.lead.update({ where: { id: lead.id }, data: { sdrId } })
    }
  }

  if (!conversa) {
    conversa = await db.conversa.create({
      data: {
        companyId,
        leadId: lead.id,
        professionalId: ownerId,
        assignedUserId: lead.sdrId || null,
        phone,
        app: 'whatsapp',
        channel: origin,
        startedAt: occurredAt,
        lastMessageAt: occurredAt,
        lastInboundAt: isIncoming ? occurredAt : null,
        unreadCount: 0,
      },
    })
  } else if (!conversa.leadId || (lead.sdrId && (conversa.assignedUserId !== lead.sdrId || conversa.assignedProfessionalId))) {
    conversa = await db.conversa.update({
      where: { id: conversa.id },
      data: {
        leadId: lead.id,
        ...(lead.sdrId ? { assignedUserId: lead.sdrId, assignedProfessionalId: null } : {}),
      },
    })
  }

  if (providerMessageId) {
    const existingMessage = await db.mensagem.findFirst({
      where: { conversationId: conversa.id, providerMessageId },
      select: { id: true },
    })

    if (existingMessage) {
      return { action: 'duplicate_message', leadId: lead.id, conversaId: conversa.id, messageId: existingMessage.id }
    }
  }

  const mensagem = await db.mensagem.create({
    data: {
      conversationId: conversa.id,
      sender,
      content: messageText || '(midia)',
      providerMessageId: providerMessageId || null,
      rawJson: mediaUrl
        ? {
          ...(rawPayload && typeof rawPayload === 'object' ? rawPayload : {}),
          mediaUrl,
          mediaType,
          providerMediaType: providerMediaType || mediaType,
          isSticker: providerMediaType === 'sticker',
        }
        : rawPayload,
      origin,
      ...(sender === 'profissional' ? { deliveryStatus: 'sent', sentAt: occurredAt } : {}),
      ...(messageAt ? { createdAt: occurredAt } : {}),
    },
  })

  await db.conversa.update({
    where: { id: conversa.id },
    data: {
      updatedAt: new Date(),
      ...(opts.deferActivity ? {} : { lastMessageAt: occurredAt }),
      ...(isIncoming ? {
        ...(opts.deferActivity ? {} : { lastInboundAt: occurredAt }),
        ...(/^(?:stop|parar|sair|n[aã]o quero receber (?:mensagens|lembretes))[.!]?$/iu.test(messageText.trim()) ? { appointmentFollowUpAllowed: false } : {}),
        unreadCount: { increment: 1 },
      } : {}),
      status: 'OPEN',
      resolvedAt: null,
    },
  })

  if (opts.deferActivity) {
    await db.conversa.updateMany({
      where: { id: conversa.id, OR: [{ lastMessageAt: null }, { lastMessageAt: { lt: occurredAt } }] },
      data: { lastMessageAt: occurredAt },
    })
    if (isIncoming) await db.conversa.updateMany({
      where: { id: conversa.id, OR: [{ lastInboundAt: null }, { lastInboundAt: { lt: occurredAt } }] },
      data: { lastInboundAt: occurredAt },
    })
  }

  if (isIncoming && !opts.deferActivity) {
    await db.leadActivity.create({
      data: {
        leadId: lead.id,
        type: 'sistema',
        content: action === 'created'
          ? `Lead criado automaticamente via ${origin}. Nome: "${pushName || 'Contato WhatsApp'}".`
          : `Novo contato recebido via ${origin}: "${messageText?.substring(0, 120) || '(midia)'}"`,
        createdBy: 'Sistema',
      },
    })
  }

  return { action, leadId: lead.id, conversaId: conversa.id, messageId: mensagem.id }
}

export async function processIncomingMessage(
  opts: PersistWhatsAppMessageOptions,
  db: WhatsAppPersistence = prisma,
) {
  return persistWhatsAppMessage(opts, 'cliente', db)
}

export async function processOutgoingMessage(
  opts: PersistWhatsAppMessageOptions,
  db: WhatsAppPersistence = prisma,
) {
  return persistWhatsAppMessage(opts, 'profissional', db)
}

function getMetaTimestamp(value: any) {
  const timestamp = Number(value?.timestamp || 0)
  const time = new Date(timestamp * 1000)
  return timestamp > 0 && Number.isFinite(+time) && +time < Date.now() + 300_000 ? time : null
}

function getMetaText(value: any) {
  return value?.text?.body
    || value?.image?.caption
    || value?.video?.caption
    || value?.document?.caption
    || value?.sticker?.caption
    || value?.button?.text
    || value?.interactive?.button_reply?.title
    || value?.interactive?.list_reply?.title
    || ''
}

function getMetaEchoPhone(msg: any, contacts: any[]) {
  const candidates = [
    msg?.to,
    msg?.recipient,
    msg?.recipient_id,
    msg?.customer?.wa_id,
    msg?.customer?.phone,
    msg?.contact?.wa_id,
    msg?.contact?.phone,
    msg?.context?.to,
    msg?.context?.recipient,
    msg?.context?.recipient_id,
    contacts.length === 1 ? contacts[0]?.wa_id : null,
  ]

  for (const candidate of candidates) {
    if (!candidate) continue
    if (typeof candidate === 'object') {
      const phone = metaPhone(candidate.wa_id || candidate.phone || candidate.id)
      if (phone) return phone
      continue
    }
    const phone = metaPhone(candidate)
    if (phone) return phone
  }

  return ''
}

function getMetaContactAvatar(contactInfo: any, msg: any) {
  return contactInfo?.profile?.picture
    || contactInfo?.profile?.profile_picture_url
    || contactInfo?.profile_pic_url
    || contactInfo?.picture
    || msg?.profile?.picture
    || msg?.profile_pic_url
    || null
}

export async function handleEvolutionPayload(
  body: any,
  empresa: { id: number; ownerId: number | null; name: string },
  db: WhatsAppPersistence = prisma,
) {
  const event = body.event || ''
  if (!event.includes('messages') && !event.includes('MESSAGES')) {
    return { received: true, ignored: true, reason: 'not_message_event' }
  }

  const data = body.data || body
  const key = data.key || {}

  const remoteJid = key.remoteJid || data.remoteJid || ''
  if (remoteJid.includes('@g.us') || remoteJid.includes('@broadcast')) {
    return { received: true, ignored: true, reason: 'group' }
  }

  const phone = normalizePhone(remoteJid)
  const pushName = data.pushName || data.senderName || ''
  const messageObj = data.message || {}
  const messageText = messageObj.conversation
    || messageObj.extendedTextMessage?.text
    || messageObj.imageMessage?.caption
    || messageObj.videoMessage?.caption
    || ''
  const providerMessageId = key.id || data.messageId || data.id || null

  if (!phone) {
    return { received: true, ignored: true, reason: 'no_phone' }
  }

  const processMessage = key.fromMe === true ? processOutgoingMessage : processIncomingMessage
  const result = await processMessage({
    companyId: empresa.id,
    ownerId: empresa.ownerId,
    phone,
    pushName,
    messageText,
    rawPayload: body,
    origin: 'WhatsApp',
    providerMessageId,
  }, db)

  return { success: true, ...result }
}

export async function handleUazapiPayload(
  body: any,
  empresa: { id: number; ownerId: number | null; name: string },
  db: WhatsAppPersistence = prisma,
) {
  const event = String(body?.event || body?.EventType || body?.eventType || '').toLowerCase()
  if (event && event !== 'messages' && event !== 'message') {
    return { received: true, ignored: true, reason: 'not_message_event' }
  }

  const message = body?.message || body?.data?.message || body?.data || body
  if (!message || typeof message !== 'object') {
    return { received: true, ignored: true, reason: 'no_message' }
  }

  if (message.wasSentByApi === true) {
    return { received: true, ignored: true, reason: 'sent_by_api' }
  }

  const chatId = String(message.chatid || message.chatId || message.remoteJid || '')
  if (message.isGroup === true || chatId.includes('@g.us') || chatId.includes('@broadcast')) {
    return { received: true, ignored: true, reason: 'group' }
  }

  // UAZAPI may send a privacy-protected LID in sender. chatid contains the real contact JID.
  const phone = normalizePhone(chatId || message.sender || message.from || '')
  if (!phone) {
    return { received: true, ignored: true, reason: 'no_phone' }
  }

  const content = message.content || {}
  const messageText = message.text
    || message.body
    || message.caption
    || content.text
    || content.caption
    || content.conversation
    || ''
  const pushName = message.senderName
    || message.pushName
    || message.chatName
    || body?.senderName
    || ''
  const providerMessageId = message.messageid || message.messageId || message.id || body?.id || null

  const processMessage = message.fromMe === true ? processOutgoingMessage : processIncomingMessage
  const result = await processMessage({
    companyId: empresa.id,
    ownerId: empresa.ownerId,
    phone,
    pushName,
    messageText,
    rawPayload: body,
    origin: 'WhatsApp',
    providerMessageId,
  }, db)

  return { success: true, ...result }
}

type MetaNotification = {
  kind: 'message' | 'echo' | 'status' | 'contacts'
  phoneNumberId: string
  wabaId: string
  receivedAt: string
  phone?: string
  name?: string
  avatar?: string | null
  message: any
}

const META_INBOX_PREFIX = 'meta:inbox:'
const metaCompanySelection = { id: true, ownerId: true, metaPhoneNumberId: true, metaWabaId: true, isActive: true } as const
const metaPhone = (value: unknown) => typeof value === 'string' && /^\+?\d{8,15}$/.test(value) ? value.replace(/^\+/, '') : ''
const metaEventTypes = { contacts: 'contacts.sync', message: 'message.received', echo: 'message.sent_from_phone', status: 'message.status' } as const

// Acknowledge the HTTP request only after the notifications have been durably inserted.
export async function handleMetaMessages(body: any, clinic?: { id: number }, db = prisma) {
  const summary = { accepted: 0, duplicates: 0, ignored: 0, mismatched: 0 }
  const rows: Array<{ companyId: number; provider: string; eventKey: string; eventType: string; payload: any }> = []
  const receivedAt = new Date().toISOString()
  for (const entry of Array.isArray(body?.entry) ? body.entry : []) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      const echo = change?.field === 'smb_message_echoes' || change?.field === 'message_echoes'
      const syncing = change?.field === 'smb_app_state_sync'
      if (!syncing && !echo && change?.field !== 'messages') { summary.ignored++; continue }
      const value = change.value || {}
      const phoneNumberId = typeof value.metadata?.phone_number_id === 'string' ? value.metadata.phone_number_id : ''
      const wabaId = typeof entry.id === 'string' ? entry.id : ''
      const company = phoneNumberId && (clinic
        ? await db.empresa.findFirst({ where: { id: clinic.id, isActive: true, metaPhoneNumberId: phoneNumberId }, select: metaCompanySelection })
        : await findCompanyByMetaPhoneId(phoneNumberId, db))
      if (!company || (company.metaWabaId && company.metaWabaId !== wabaId)) {
        summary.mismatched++
        console.warn('[Webhook/Meta] Evento de número ou WABA divergente', { companyId: clinic?.id, field: change.field })
        continue
      }
      if (syncing) {
        if (!wabaId || company.metaWabaId !== wabaId || !Array.isArray(value.state_sync)) { summary.ignored++; continue }
        const changes = value.state_sync.map(parseChange).filter(Boolean)
        for (let i = 0; i < changes.length; i += 25) {
          const message = changes.slice(i, i + 25)
          const hash = createHash('sha256').update(JSON.stringify([wabaId, message])).digest('hex')
          rows.push({ companyId: company.id, provider: 'meta', eventType: 'contacts.sync',
            eventKey: META_INBOX_PREFIX + company.id + ':' + phoneNumberId + ':contacts:' + hash,
            payload: { kind: 'contacts', phoneNumberId, wabaId, receivedAt, message } })
        }
        continue
      }
      const contacts = Array.isArray(value.contacts) ? value.contacts : []
      const messages = echo ? value.message_echoes || value.smb_message_echoes || value.messages || value.echoes : value.messages
      const add = async (kind: MetaNotification['kind'], message: any, phone?: string) => {
        const id = typeof message?.id === 'string' && message.id.trim() ? message.id : ''
        if (kind === 'status' && (!id || typeof message.status !== 'string')) { summary.ignored++; return }
        const fallback = id || createHash('sha256').update(JSON.stringify([phone, message])).digest('hex')
        const suffix = kind === 'status' ? `${id}:${String(message.status)}:${message.timestamp || ''}` : id || fallback
        // Processed entries from the previous implementation still suppress a replay for this clinic.
        if (id && await db.whatsAppWebhookEvent.findFirst({
          where: { companyId: company.id, eventKey: `meta:${kind}:${suffix}`, status: 'processed' }, select: { id: true },
        })) { summary.duplicates++; return }
        const contact = phone ? contacts.find((c: any) => metaPhone(c?.wa_id) === phone) : null
        const payload: MetaNotification = {
          kind, phoneNumberId, wabaId, receivedAt, message,
          ...(phone ? { phone, name: typeof contact?.profile?.name === 'string' ? contact.profile.name : '', avatar: getMetaContactAvatar(contact, message) } : {}),
        }
        rows.push({ companyId: company.id, provider: 'meta', eventKey: `${META_INBOX_PREFIX}${company.id}:${phoneNumberId}:${kind}:${suffix}`, eventType: metaEventTypes[kind], payload })
      }
      for (const message of Array.isArray(messages) ? messages : []) {
        if (!message || typeof message !== 'object' || message.type === 'status' || message.group_id) { summary.ignored++; continue }
        let phone = echo ? getMetaEchoPhone(message, contacts) : metaPhone(message.from)
        if (!phone && !echo && wabaId && company.metaWabaId === wabaId && typeof message.from_user_id === 'string' && message.from_user_id) {
          const saved = await db.whatsAppContact.findMany({
            where: { companyId: company.id, phoneNumberId, wabaId, userId: message.from_user_id, name: { not: null }, phone: { not: null } },
            select: { phone: true }, take: 2,
          })
          if (saved.length === 1) phone = metaPhone(saved[0].phone)
        }
        if (!phone) { summary.ignored++; continue }
        await add(echo ? 'echo' : 'message', message, phone)
      }
      for (const status of !echo && Array.isArray(value.statuses) ? value.statuses : []) await add('status', status)
    }
  }
  if (rows.length) {
    const inserted = await db.whatsAppWebhookEvent.createMany({ data: rows, skipDuplicates: true })
    summary.accepted = inserted.count
    summary.duplicates += rows.length - inserted.count
  }
  return summary
}

type MetaMediaJob = { kind: 'media'; phoneNumberId: string; wabaId: string; messageId: number; descriptor: NonNullable<ReturnType<typeof getMetaMediaDescriptor>> }
type MetaActivityJob = { kind: 'activity'; phoneNumberId: string; wabaId: string; leadId: number; content: string }
type MetaBotJob = { kind: 'bot'; phoneNumberId: string; wabaId: string; messageId: number }
type MetaJob = MetaNotification | MetaMediaJob | MetaActivityJob | MetaBotJob
type InboxRow = { id: number; companyId: number | null; eventKey: string; attempts: number; payload: unknown; eventType: string | null }
const MAX_META_ATTEMPTS = 5
const META_LEASE_MS = 120_000
class PermanentMetaError extends Error {}
class LostMetaLease extends Error {}

async function verifyJobClinic(db: Pick<typeof prisma, 'empresa'>, event: InboxRow, job: MetaJob) {
  const company = event.companyId ? await db.empresa.findFirst({
    where: { id: event.companyId, isActive: true, metaPhoneNumberId: job.phoneNumberId }, select: metaCompanySelection,
  }) : null
  if (!company || (company.metaWabaId && company.metaWabaId !== job.wabaId)) throw new PermanentMetaError('Conexão Meta alterada.')
  return company
}

type MetaInboxLane = 'message' | 'media' | 'activity' | 'contacts'
export async function processMetaInbox(db = prisma, options: { now?: Date; resolveMedia?: MetaMediaResolver; lane?: MetaInboxLane } = {}) {
  const now = options.now ?? new Date()
  const base = { provider: 'meta', eventKey: { startsWith: META_INBOX_PREFIX } }
  const laneFilter = options.lane === 'message' ? { notIn: ['message.media', 'message.activity', 'message.bot', 'contacts.sync'] }
    : options.lane === 'contacts' ? { equals: 'contacts.sync' }
    : options.lane === 'activity' ? { in: ['message.activity', 'message.bot'] }
      : options.lane === 'media' ? { equals: 'message.media' } : undefined
  const due = { ...base, eventType: laneFilter, OR: [
    { status: 'pending', OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
    { status: 'processing', leaseUntil: { lte: now } },
  ] }
  const candidates = await db.whatsAppWebhookEvent.findMany({
    where: due, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 20,
    select: { id: true, companyId: true, eventKey: true, eventType: true, attempts: true, payload: true },
  })

  const process = async (event: InboxRow) => {
    const token = randomUUID()
    const claimedAt = options.now ?? new Date()
    const leaseUntil = new Date(+claimedAt + META_LEASE_MS)
    const claim = await db.whatsAppWebhookEvent.updateMany({
      where: { ...due, id: event.id, attempts: event.attempts },
      data: { status: 'processing', leaseToken: token, leaseUntil, attempts: { increment: 1 } },
    })
    if (!claim.count) return
    const owns = { id: event.id, leaseToken: token }
    const job = event.payload as MetaJob
    try {
      if (event.attempts >= MAX_META_ATTEMPTS) throw new PermanentMetaError('Tentativas esgotadas após interrupção.')
      // The network and filesystem are never used in the transaction that inserts inbound messages.
      let attachment: MetaMediaAttachment | undefined
      if (job.kind === 'media') {
        const company = await verifyJobClinic(db, event, job)
        attachment = await (options.resolveMedia || resolveMetaMedia)({ companyId: company.id, ...job.descriptor })
      }
      await db.$transaction(async tx => {
        const company = await verifyJobClinic(tx, event, job)
        const enqueueChild = async (payload: MetaMediaJob | MetaActivityJob | MetaBotJob) => {
          const kind = payload.kind
          await tx.whatsAppWebhookEvent.createMany({ skipDuplicates: true, data: [{
            companyId: company.id, provider: 'meta', eventKey: `${event.eventKey}:${kind}`, eventType: `message.${kind}`, payload,
          }] })
        }
        if (job.kind === 'contacts') {
          const scope = { companyId: company.id, phoneNumberId: job.phoneNumberId, wabaId: job.wabaId }
          const active = await tx.whatsAppConnection.findFirst({ where: { ...scope, provider: 'meta', officialMode: 'coexistence', status: 'connected' } })
          if (!active || company.metaWabaId !== job.wabaId) throw new PermanentMetaError('Conexão alterada.')
          for (const change of job.message) await storeChange(tx, scope, change)
          await tx.whatsAppContactSync.upsert({ where: { companyId_phoneNumberId_wabaId: scope },
            create: { ...scope, status: 'received' }, update: { status: 'received' } })
        } else if (job.kind === 'media') {
          const target = await tx.mensagem.findFirst({ where: { id: job.messageId, conversation: { companyId: company.id } }, select: { id: true, rawJson: true } })
          if (!target) throw new PermanentMetaError('Mensagem do anexo não encontrada.')
          await tx.mensagem.update({ where: { id: target.id }, data: { rawJson: {
            ...(target.rawJson as object || {}), mediaUrl: attachment!.mediaUrl, mediaType: attachment!.mediaType, mediaState: 'ready',
          } } })
        } else if (job.kind === 'activity') {
          const lead = await tx.lead.findFirst({ where: { id: job.leadId, companyId: company.id }, select: { id: true } })
          if (!lead) throw new PermanentMetaError('Lead da atividade não encontrado.')
          await tx.leadActivity.create({ data: { leadId: lead.id, content: job.content, type: 'sistema', createdBy: 'Sistema' } })
        } else if (job.kind === 'bot') {
          await tx.$executeRaw`
            INSERT INTO bot_runs(company_id, agent_id, conversation_id, message_id, updated_at)
            SELECT e.id, a.id, c.id, m.id, CURRENT_TIMESTAMP
            FROM mensagens m
            JOIN conversas c ON c.id = m.conversation_id
            JOIN empresas e ON e.id = c.company_id
            JOIN agentes_ia a ON a.company_id = e.id
            JOIN bot_configuracoes b ON b.agent_id = a.id
            LEFT JOIN bot_sessions s ON s.conversation_id = c.id
            WHERE m.id = ${job.messageId} AND e.id = ${company.id} AND e.is_active
              AND e.whatsapp_provider = 'meta' AND m.sender::text = 'cliente' AND m.provider_message_id IS NOT NULL
              AND a.is_active AND b.verified_at IS NOT NULL AND m.created_at >= a.activated_at
              AND COALESCE(s.paused, false) = false
            ON CONFLICT(message_id) DO NOTHING`
        } else if (job.kind === 'status') {
          const status = job.message
          await updateWhatsAppMessageStatus({
            companyId: company.id, providerMessageId: status.id, status: status.status,
            errorCode: status.errors?.[0]?.code ? String(status.errors[0].code) : null,
            occurredAt: getMetaTimestamp(status) || new Date(job.receivedAt),
          }, tx)
        } else {
          if (!job.phone || !company.ownerId) throw new Error('Clínica sem proprietário ou mensagem sem contato válido.')
          await tx.$queryRaw`SELECT 1::int FROM pg_advisory_xact_lock(hashtextextended(${`meta-contact:${company.id}:${job.phone}`}, 0))`
          if (job.kind === 'message') await tx.$queryRaw`SELECT set_config('sellclin.meta_inbox_ingest', 'on', true)`
          const message = job.message
          const descriptor = getMetaMediaDescriptor(message)
          const persist = job.kind === 'echo' ? processOutgoingMessage : processIncomingMessage
          const saved = await persist({
            contactScope: { companyId: company.id, phoneNumberId: job.phoneNumberId, wabaId: job.wabaId },
            companyId: company.id, ownerId: company.ownerId, phone: job.phone, pushName: job.name || '', avatarUrl: job.avatar,
            messageText: getMetaText(message), origin: 'WhatsApp Official', providerMessageId: typeof message.id === 'string' ? message.id : null,
            messageAt: getMetaTimestamp(message) || new Date(job.receivedAt), deferActivity: true,
            rawPayload: descriptor ? { ...message, mediaState: 'pending', mediaType: descriptor.mediaType, providerMediaType: descriptor.providerMediaType, isSticker: descriptor.providerMediaType === 'sticker' } : message,
          }, tx)
          if (!saved.messageId) throw new Error('Mensagem não persistida.')
          const address = { phoneNumberId: job.phoneNumberId, wabaId: job.wabaId }
          if (descriptor && saved.action !== 'duplicate_message') await enqueueChild({ ...address, kind: 'media', messageId: saved.messageId, descriptor })
          if (job.kind === 'message' && saved.action !== 'duplicate_message' && saved.leadId) {
            if (message.id) await enqueueChild({ ...address, kind: 'bot', messageId: saved.messageId })
            await enqueueChild({ ...address, kind: 'activity', leadId: saved.leadId,
              content: saved.action === 'created' ? 'Lead criado automaticamente via WhatsApp Official.' : 'Nova mensagem recebida via WhatsApp Official.' })
          }
        }
        const completed = await tx.whatsAppWebhookEvent.updateMany({ where: owns,
          data: { status: 'processed', processedAt: new Date(), nextAttemptAt: null, errorMessage: null, leaseToken: null, leaseUntil: null } })
        if (!completed.count) throw new LostMetaLease()
      }, { timeout: 15_000 })
    } catch (error) {
      if (error instanceof LostMetaLease) return
      const terminal = error instanceof PermanentMetaError || event.attempts + 1 >= MAX_META_ATTEMPTS
      const code = error instanceof PermanentMetaError ? 'CONNECTION_OR_TARGET_INVALID' : job.kind === 'media' ? 'MEDIA_UNAVAILABLE' : 'PERSISTENCE_FAILED'
      await db.$transaction(async tx => {
        const updated = await tx.whatsAppWebhookEvent.updateMany({ where: owns, data: {
          status: terminal ? 'failed' : 'pending',
          nextAttemptAt: terminal ? null : new Date(+claimedAt + 15_000 * 2 ** event.attempts),
          errorMessage: code, leaseToken: null, leaseUntil: null,
        } })
        if (updated.count && terminal && job.kind === 'media' && event.companyId) {
          const target = await tx.mensagem.findFirst({ where: { id: job.messageId, conversation: { companyId: event.companyId } }, select: { id: true, rawJson: true } })
          if (target) await tx.mensagem.update({ where: { id: target.id }, data: { rawJson: { ...(target.rawJson as object || {}), mediaState: 'failed' } } })
        }
      })
      if (terminal) console.error('[Webhook/Meta] Evento com falha definitiva', { eventId: event.id, companyId: event.companyId, code })
    }
  }

  // Keep attachments isolated from message delivery while bounding concurrent provider downloads.
  const media = candidates.filter(event => event.eventType === 'message.media')
  const inbound = candidates.filter(event => event.eventType !== 'message.media')
  await Promise.all([
    (async () => { for (const event of inbound) await process(event) })(),
    (async () => { for (const event of media) await process(event) })(),
  ])
}

export function startMetaInboxWorker() {
  const running = new Set<MetaInboxLane>()
  let lastQueueCheck = 0
  const tick = async (lane: MetaInboxLane) => {
    if (running.has(lane)) return
    running.add(lane)
    try {
      await processMetaInbox(prisma, { lane })
      const now = Date.now()
      if (lane === 'message' && now - lastQueueCheck > 60_000) {
        lastQueueCheck = now
        const stuck = await prisma.whatsAppWebhookEvent.count({ where: {
          provider: 'meta', eventKey: { startsWith: META_INBOX_PREFIX }, status: { in: ['pending', 'processing'] },
          eventType: 'message.received', createdAt: { lt: new Date(now - 300_000) },
        } })
        if (stuck) console.warn('[Webhook/Meta] Fila de mensagens com atraso superior a cinco minutos', { count: stuck })
      }
    } catch {
      console.error('[Webhook/Meta] Falha no processamento da fila.', { lane })
    } finally {
      running.delete(lane)
    }
  }
  const lanes: MetaInboxLane[] = ['message', 'media', 'activity', 'contacts']
  const run = () => { for (const lane of lanes) void tick(lane) }
  run()
  return setInterval(run, 2500).unref()
}
