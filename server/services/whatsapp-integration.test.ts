import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { buildMetaConnectUrl, verifyMetaState } from './meta-whatsapp.js'
import { handleMetaMessages as enqueueMeta, processMetaInbox, handleUazapiPayload, processIncomingMessage, processOutgoingMessage } from './whatsapp-integration.js'
import { chooseSdrForCompany } from './sdr-routing.js'

type RecordData = Record<string, any>

function matches(row: RecordData, where: RecordData): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (value === undefined) return true
    if (key === 'OR') return value.some((part: RecordData) => matches(row, part))
    if (value && typeof value === 'object') {
      if ('lt' in value) return row[key] != null && row[key] < value.lt
      if ('lte' in value) return row[key] != null && row[key] <= value.lte
      if ('startsWith' in value) return row[key].startsWith(value.startsWith)
      if ('equals' in value) return row[key] === value.equals
      if ('not' in value) return row[key] !== value.not
      if ('notIn' in value) return !value.notIn.includes(row[key])
      if ('in' in value) return value.in.includes(row[key])
      return matches(row[key] || {}, value)
    }
    return row[key] === value
  })
}
function applyUpdates(row: RecordData, changes: RecordData) {
  for (const [key, value] of Object.entries(changes)) row[key] = value?.increment === undefined ? value : (row[key] || 0) + value.increment
}
async function handleMetaMessages(body: any, company: { id: number; ownerId: number }, db: any, options?: Parameters<typeof processMetaInbox>[1]) {
  db.metaCompanies.set(company.id, { ...company, isActive: true, metaPhoneNumberId: 'meta-phone-1', metaWabaId: null })
  const accepted = await enqueueMeta(body, company, db)
  await processMetaInbox(db, options)
  await processMetaInbox(db, options)
  return accepted
}

const contactInput = { companyId: 5, ownerId: 10, phone: '5511999000000', pushName: '', messageText: 'Oi', rawPayload: {}, origin: 'WhatsApp' }
test('a later inbound name replaces an automatic placeholder and preserves manually edited names', async () => {
  const { db, state } = createFakeDatabase()
  await processOutgoingMessage({ ...contactInput, pushName: 'Nome da clínica' }, db)
  assert.equal(state.leads[0].name, 'Contato WhatsApp')
  await processIncomingMessage({ ...contactInput, pushName: '  Ana   Silva  ' }, db)
  assert.equal(state.leads[0].name, 'Ana Silva')
  state.leads[0].name = 'Ana — cadastro da equipe'
  await processIncomingMessage({ ...contactInput, pushName: 'Nome do perfil mudou' }, db)
  assert.equal(state.leads[0].name, 'Ana — cadastro da equipe')
  assert.equal(state.leads.length, 1)
  assert.equal(state.conversations.length, 1)
})

test('empty, generic, phone-only and outgoing names never replace the placeholder', async () => {
  const { db, state } = createFakeDatabase()
  await processIncomingMessage(contactInput, db)
  for (const pushName of ['', '   ', 'Contato WhatsApp', '+55 (11) 99900-0000']) {
    await processIncomingMessage({ ...contactInput, pushName }, db)
    assert.equal(state.leads[0].name, 'Contato WhatsApp')
  }
  await processOutgoingMessage({ ...contactInput, pushName: 'Clínica' }, db)
  assert.equal(state.leads[0].name, 'Contato WhatsApp')
})

test('placeholder correction is restricted to automatically created leads in the current clinic', async () => {
  const { db, state } = createFakeDatabase()
  await processIncomingMessage(contactInput, db)
  await processIncomingMessage({ ...contactInput, companyId: 6 }, db)
  await processIncomingMessage({ ...contactInput, pushName: 'Ana' }, db)
  assert.equal(state.leads[1].name, 'Contato WhatsApp')
  state.leads[0].name = 'Contato WhatsApp'
  state.leads[0].tags = []
  await processIncomingMessage({ ...contactInput, pushName: 'Outro nome' }, db)
  assert.equal(state.leads[0].name, 'Contato WhatsApp')
})

test('a concurrent team name edit wins over the webhook name update', async () => {
  const { db, state } = createFakeDatabase()
  await processIncomingMessage(contactInput, db)
  const update = db.lead.updateMany
  db.lead.updateMany = async (args: any) => {
    state.leads[0].name = 'Nome salvo pela equipe'
    return update(args)
  }
  await processIncomingMessage({ ...contactInput, pushName: 'Nome WhatsApp' }, db)
  assert.equal(state.leads[0].name, 'Nome salvo pela equipe')
})

test('Meta inbound profile repairs a lead first created by an event without a name', async () => {
  const { db, state } = createFakeDatabase()
  await processIncomingMessage({ ...contactInput, phone: '5511999990001' }, db)
  await handleMetaMessages(metaInboundPayload('repair-name-1', 'Olá'), { id: 5, ownerId: 10, name: 'Clínica' }, db)
  assert.equal(state.leads[0].name, 'Lead Meta')
})

function createFakeDatabase(options: { failFirstMessageCreate?: boolean; routingMode?: string; sdrs?: Array<{ id: number; leadRoutingWeight: number }> } = {}) {
  const state = {
    leads: [] as RecordData[],
    conversations: [] as RecordData[],
    messages: [] as RecordData[],
    activities: [] as RecordData[],
    webhookEvents: [] as RecordData[],
  }

  let nextLeadId = 1
  let nextConversationId = 1
  let nextMessageId = 1
  let nextActivityId = 1
  let shouldFailMessageCreate = options.failFirstMessageCreate === true

  const metaCompanies = new Map()
  const db = {
    metaCompanies,
    empresa: {
      findUnique: async () => ({ leadRoutingMode: options.routingMode || 'manual' }),
      findFirst: async ({ where }: any) => [...metaCompanies.values()].find(row => matches(row, where)) || null,
      findMany: async ({ where }: any) => [...metaCompanies.values()].filter(row => matches(row, where)),
    },
    usuario: { findMany: async () => options.sdrs || [] },
    lead: {
      updateMany: async ({ where, data }: any) => {
        const rows = state.leads.filter(lead => lead.id === where.id && lead.companyId === where.companyId && lead.name === where.name && lead.tags?.includes(where.tags.has))
        rows.forEach(lead => Object.assign(lead, data))
        return { count: rows.length }
      },
      findFirst: async ({ where }: any) => state.leads.find(lead => matches(lead, where)) || null,
      create: async ({ data }: any) => {
        const lead = { id: nextLeadId++, ...data }
        state.leads.push(lead)
        return lead
      },
      update: async ({ where, data }: any) => {
        const lead = state.leads.find((item) => item.id === where.id)
        if (!lead) throw new Error('Lead not found')
        Object.assign(lead, data)
        return lead
      },
    },
    conversa: {
      findFirst: async ({ where }: any) => state.conversations.find(
        (conversation) => conversation.phone === where.phone && conversation.companyId === where.companyId,
      ) || null,
      create: async ({ data }: any) => {
        const conversation = { id: nextConversationId++, ...data }
        state.conversations.push(conversation)
        return conversation
      },
      update: async ({ where, data }: any) => {
        const conversation = state.conversations.find((item) => item.id === where.id)
        if (!conversation) throw new Error('Conversation not found')
        applyUpdates(conversation, data)
        return conversation
      },
      updateMany: async ({ where, data }: any) => {
        const rows = state.conversations.filter(row => matches(row, where))
        rows.forEach(row => applyUpdates(row, data))
        return { count: rows.length }
      },
    },
    mensagem: {
      findFirst: async ({ where }: any) => state.messages.find(message => matches({
        ...message, conversation: state.conversations.find(row => row.id === message.conversationId),
      }, where)) || null,
      update: async ({ where, data }: any) => {
        const message = state.messages.find(row => matches(row, where))!
        applyUpdates(message, data)
        return message
      },
      create: async ({ data }: any) => {
        if (shouldFailMessageCreate) {
          shouldFailMessageCreate = false
          throw new Error('Temporary database failure')
        }
        const message = { id: nextMessageId++, ...data }
        state.messages.push(message)
        return message
      },
    },
    leadActivity: {
      create: async ({ data }: any) => {
        const activity = { id: nextActivityId++, ...data }
        state.activities.push(activity)
        return activity
      },
    },
    whatsAppWebhookEvent: {
      findFirst: async ({ where }: any) => state.webhookEvents.find(row => matches(row, where)) || null,
      findMany: async ({ where }: any) => state.webhookEvents.filter(row => matches(row, where)).map(row => ({ ...row })),
      createMany: async ({ data }: any) => {
        let count = 0
        for (const row of data) {
          if (state.webhookEvents.some(event => event.eventKey === row.eventKey)) continue
          state.webhookEvents.push({ id: state.webhookEvents.length + 1, status: 'pending', attempts: 0, nextAttemptAt: null, ...row })
          count++
        }
        return { count }
      },
      updateMany: async ({ where, data }: any) => {
        const rows = state.webhookEvents.filter(row => matches(row, where))
        rows.forEach(row => applyUpdates(row, data))
        return { count: rows.length }
      },
    },
    $queryRaw: async () => [],
    $executeRaw: async () => 0,
    $transaction: async (callback: (tx: any) => Promise<unknown>) => {
      const snapshot = structuredClone(state)
      try { return await callback(db) }
      catch (error) {
        for (const key of Object.keys(state) as Array<keyof typeof state>) state[key].splice(0, state[key].length, ...snapshot[key])
        throw error
      }
    },
  }

  return { db: db as any, state }
}

function metaInboundPayload(messageId: string, text: string) {
  return {
    entry: [{
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: 'meta-phone-1' },
          contacts: [{ wa_id: '5511999990001', profile: { name: 'Lead Meta' } }],
          messages: [{
            id: messageId,
            from: '5511999990001',
            timestamp: '1784246400',
            type: 'text',
            text: { body: text },
          }],
        },
      }],
    }],
  }
}

const metaClinic = { id: 5, ownerId: 10, name: 'Clínica de teste' }

test('Meta conserva inbound manual mesmo com outro campo do webhook no lote', async () => {
  const { db, state } = createFakeDatabase()
  const payload = metaInboundPayload('wamid.manual-mode', 'Olá')
  await handleMetaMessages(payload, metaClinic, db)
  Object.assign(state.conversations[0], { agentId: null, status: 'PENDING' })
  const next = metaInboundPayload('wamid.manual-next', 'Outra mensagem')
  await handleMetaMessages({ entry: [{ changes: [{ field: 'history', value: {} }, ...next.entry[0].changes] }] }, metaClinic, db)
  assert.deepEqual(state.messages.map(message => message.sender), ['cliente', 'cliente'])
  assert.equal(state.conversations[0].agentId, null)
})

test('Meta conserva a mensagem e processa o próximo texto quando o anexo falha', async () => {
  const { db, state } = createFakeDatabase()
  const image = metaInboundImagePayload('wamid.bad-attachment')
  const text = metaInboundPayload('wamid.after-attachment', 'Estou aguardando')
  await handleMetaMessages({ entry: [...image.entry, ...text.entry] }, metaClinic, db, {
    resolveMedia: async () => { throw new Error('Falha simulada no download') },
  })
  assert.deepEqual(state.messages.map(message => message.providerMessageId), ['wamid.bad-attachment', 'wamid.after-attachment'])
})

test('Meta não retrocede a data da conversa ao receber uma mensagem atrasada', async () => {
  const { db, state } = createFakeDatabase()
  const newer = metaInboundPayload('wamid.newer', 'Nova')
  const older = metaInboundPayload('wamid.older', 'Anterior')
  older.entry[0].changes[0].value.messages[0].timestamp = String(Number(newer.entry[0].changes[0].value.messages[0].timestamp) - 3600)
  await handleMetaMessages(newer, metaClinic, db)
  const date = state.conversations[0].lastInboundAt
  await handleMetaMessages(older, metaClinic, db)
  assert.equal(state.messages.length, 2)
  assert.deepEqual(state.conversations[0].lastInboundAt, date)
  assert.deepEqual(state.conversations[0].lastMessageAt, date)
})

test('Meta não inicia dois downloads para reentregas concorrentes do mesmo evento', async () => {
  const { db } = createFakeDatabase()
  const event = metaInboundImagePayload('wamid.concurrent')
  let notifyStarted!: () => void
  let release!: () => void
  const started = new Promise<void>(done => { notifyStarted = done })
  const wait = new Promise<void>(done => { release = done })
  let downloads = 0
  const deps = { resolveMedia: async () => { downloads += 1; notifyStarted(); await wait; return { mediaUrl: 'https://sellclin.test/uploads/media/5/photo.jpg', mediaType: 'image' as const, mimeType: 'image/jpeg', size: 12 } } }
  const first = handleMetaMessages(event, metaClinic, db, deps)
  await started
  const second = handleMetaMessages(event, metaClinic, db, deps)
  await new Promise<void>(done => setImmediate(done))
  release()
  await Promise.all([first, second])
  assert.equal(downloads, 1)
})

test('Meta recupera lease abandonado após reiniciar sem duplicar a mensagem ou incrementar duas vezes', async () => {
  const { db, state } = createFakeDatabase()
  db.metaCompanies.set(metaClinic.id, { ...metaClinic, isActive: true, metaPhoneNumberId: 'meta-phone-1' })
  const payload = metaInboundPayload('wamid.restarted', 'Mensagem após reinício')
  const now = new Date()
  await enqueueMeta(payload, metaClinic, db)
  assert.equal(state.messages.length, 0)
  Object.assign(state.webhookEvents[0], { status: 'processing', attempts: 1, leaseUntil: new Date(+now - 1000), leaseToken: 'old-worker' })
  await processMetaInbox(db, { now, lane: 'message' })
  await enqueueMeta(payload, metaClinic, db)
  await processMetaInbox(db, { now, lane: 'message' })
  assert.equal(state.messages.length, 1)
  assert.equal(state.conversations[0].unreadCount, 1)
  assert.equal(state.webhookEvents[0].attempts, 2)
  assert.equal(state.webhookEvents[0].leaseToken, null)
})

test('falha na fila de IA depois do commit não desfaz a mensagem oficial', async () => {
  const { db, state } = createFakeDatabase()
  db.$executeRaw = async () => { throw new Error('Falha simulada na fila de IA') }
  await handleMetaMessages(metaInboundPayload('wamid.persisted-before-ai', 'Oi'), metaClinic, db)
  assert.equal(state.messages.length, 1)
  assert.equal(state.webhookEvents.find(event => event.eventType === 'message.received')?.status, 'processed')
  assert.equal(state.webhookEvents.find(event => event.eventType === 'message.bot')?.status, 'pending')
})

test('a migração Meta é reaplicável e preserva as chaves que impedem reentrega duplicada', async () => {
  const pg = new PGlite()
  try {
    await pg.exec("CREATE TABLE whatsapp_webhook_events (id SERIAL PRIMARY KEY, provider TEXT NOT NULL, status TEXT NOT NULL, event_key TEXT UNIQUE); INSERT INTO whatsapp_webhook_events(provider, status, event_key) VALUES ('meta', 'processed', 'meta:message:original');")
    const migration = await readFile(new URL('../../database/patches/20261130-meta-webhook-inbox.sql', import.meta.url), 'utf8')
    await pg.exec(migration)
    await pg.exec(migration)
    const insert = "INSERT INTO whatsapp_webhook_events(provider, status, event_key, next_attempt_at) VALUES ('meta', 'pending', 'meta:inbox:5:100:message:sample', now()) ON CONFLICT (event_key) DO NOTHING"
    await Promise.all([pg.exec(insert), pg.exec(insert)])
    const { rows } = await pg.query('SELECT event_key, status FROM whatsapp_webhook_events ORDER BY id')
    assert.deepEqual(rows, [{ event_key: 'meta:message:original', status: 'processed' }, { event_key: 'meta:inbox:5:100:message:sample', status: 'pending' }])
  } finally { await pg.close() }
})

function metaInboundPayloadWithAvatar(messageId: string, text: string) {
  return {
    entry: [{
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: 'meta-phone-1' },
          contacts: [{
            wa_id: '5511999990001',
            profile: { name: 'Lead Meta', picture: 'https://cdn.test/avatar.jpg' },
          }],
          messages: [{
            id: messageId,
            from: '5511999990001',
            timestamp: '1784246400',
            type: 'text',
            text: { body: text },
          }],
        },
      }],
    }],
  }
}

function metaInboundImagePayload(messageId: string) {
  return {
    entry: [{
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: 'meta-phone-1' },
          contacts: [{ wa_id: '5511999990001', profile: { name: 'Lead Meta' } }],
          messages: [{
            id: messageId,
            from: '5511999990001',
            timestamp: '1784246400',
            type: 'image',
            image: { id: 'meta-media-1', mime_type: 'image/jpeg', caption: 'Foto recebida' },
          }],
        },
      }],
    }],
  }
}

function metaStickerPayload(messageId: string) {
  return {
    entry: [{
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: 'meta-phone-1' },
          contacts: [{ wa_id: '5511999990001', profile: { name: 'Lead Meta' } }],
          messages: [{
            id: messageId,
            from: '5511999990001',
            timestamp: '1784246400',
            type: 'sticker',
            sticker: { id: 'meta-sticker-1', mime_type: 'image/webp', animated: false },
          }],
        },
      }],
    }],
  }
}

function metaMessageEchoPayload(messageId: string) {
  return {
    entry: [{
      changes: [{
        field: 'smb_message_echoes',
        value: {
          metadata: { phone_number_id: 'meta-phone-1' },
          contacts: [{ wa_id: '5511999990001', profile: { name: 'Lead Meta' } }],
          message_echoes: [{
            id: messageId,
            to: '5511999990001',
            timestamp: '1784246400',
            type: 'text',
            text: { body: 'Mensagem enviada pelo celular' },
          }],
        },
      }],
    }],
  }
}

function metaMessageEchoRecipientPayload(messageId: string) {
  return {
    entry: [{
      changes: [{
        field: 'smb_message_echoes',
        value: {
          metadata: { phone_number_id: 'meta-phone-1' },
          message_echoes: [{
            id: messageId,
            recipient_id: '5511999990001',
            timestamp: '1784246400',
            type: 'text',
            text: { body: 'Mensagem enviada pelo celular via recipient_id' },
          }],
        },
      }],
    }],
  }
}

test('WhatsApp Oficial cria lead, conversa e mensagem sem duplicar retry', async () => {
  process.env.META_APP_ID = 'meta-app-test'
  process.env.META_APP_SECRET = 'meta-secret-test'
  process.env.META_WHATSAPP_CONFIG_ID = 'cloud-config-id'
  process.env.META_WHATSAPP_REDIRECT_URI = 'https://sellclin.test/api/whatsapp/meta/callback'
  process.env.JWT_SECRET = 'jwt-secret-for-whatsapp-tests'

  const connectUrl = new URL(buildMetaConnectUrl(5, 10, 'cloud_api'))
  assert.equal(connectUrl.searchParams.get('config_id'), 'cloud-config-id')
  const stateToken = connectUrl.searchParams.get('state')
  assert.ok(stateToken)
  assert.equal(verifyMetaState(stateToken).officialMode, 'cloud_api')

  const { db, state } = createFakeDatabase()
  const company = { id: 5, ownerId: 10, name: 'Clinica Oficial' }
  const payload = metaInboundPayload('wamid.official-1', 'Quero agendar uma avaliacao')

  await handleMetaMessages(payload, company, db)
  await handleMetaMessages(payload, company, db)

  assert.equal(state.leads.length, 1)
  assert.equal(state.leads[0].status, 'prospect_lead')
  assert.equal(state.leads[0].origin, 'WhatsApp Official')
  assert.deepEqual(state.leads[0].tags, ['whatsapp-auto'])
  assert.equal(state.conversations.length, 1)
  assert.equal(state.messages.length, 1)
  assert.equal(state.messages[0].providerMessageId, 'wamid.official-1')
  assert.equal(state.activities.length, 1)
})

test('novo lead do WhatsApp recebe SDR e a conversa acompanha o mesmo responsavel', async () => {
  const { db, state } = createFakeDatabase({ routingMode: 'automatic_equal', sdrs: [{ id: 42, leadRoutingWeight: 1 }] })
  const input = { companyId: 5, ownerId: 10, phone: '5511999000000', pushName: 'Mateus', messageText: 'Oi', rawPayload: {}, origin: 'WhatsApp' }
  await processIncomingMessage(input, db)
  assert.equal(state.leads[0].sdrId, 42)
  assert.equal(state.conversations[0].assignedUserId, 42)
  await processIncomingMessage({ ...input, messageText: 'Outra mensagem' }, db)
  assert.equal(state.leads.length, 1)
  assert.equal(state.conversations.length, 1)
  assert.equal(state.conversations[0].assignedUserId, 42)
})

test('roleta igual distribui entre os SDRs configurados', async () => {
  const { db } = createFakeDatabase({ routingMode: 'automatic_equal', sdrs: [
    { id: 11, leadRoutingWeight: 1 }, { id: 12, leadRoutingWeight: 1 }, { id: 13, leadRoutingWeight: 1 },
  ] })
  const originalRandom = Math.random
  try {
    Math.random = () => 0
    assert.equal(await chooseSdrForCompany(db, 5), 11)
    Math.random = () => 0.5
    assert.equal(await chooseSdrForCompany(db, 5), 12)
    Math.random = () => 0.99
    assert.equal(await chooseSdrForCompany(db, 5), 13)
  } finally {
    Math.random = originalRandom
  }
})

test('lead existente mantem seu SDR e atualiza conversa antiga para ele', async () => {
  const { db, state } = createFakeDatabase({ routingMode: 'automatic_equal', sdrs: [{ id: 99, leadRoutingWeight: 1 }] })
  state.leads.push({ id: 7, companyId: 5, phone: '5511888000000', sdrId: 17 })
  state.conversations.push({ id: 8, companyId: 5, phone: '5511888000000', leadId: 7, assignedUserId: null })
  await processIncomingMessage({ companyId: 5, ownerId: 10, phone: '5511888000000', pushName: 'Existente', messageText: 'Oi', rawPayload: {}, origin: 'WhatsApp' }, db)
  assert.equal(state.leads[0].sdrId, 17)
  assert.equal(state.conversations[0].assignedUserId, 17)
})

test('contato antigo sem responsavel recebe SDR quando envia nova mensagem', async () => {
  const { db, state } = createFakeDatabase({ routingMode: 'automatic_equal', sdrs: [{ id: 44, leadRoutingWeight: 1 }] })
  state.leads.push({ id: 7, companyId: 5, phone: '5511888000000', sdrId: null })
  state.conversations.push({ id: 8, companyId: 5, phone: '5511888000000', leadId: 7, assignedUserId: null, assignedProfessionalId: null })
  await processIncomingMessage({ companyId: 5, ownerId: 10, phone: '5511888000000', pushName: 'Existente', messageText: 'Oi', rawPayload: {}, origin: 'WhatsApp' }, db)
  assert.equal(state.leads[0].sdrId, 44)
  assert.equal(state.conversations[0].assignedUserId, 44)
})

test('mensagem nova preserva responsavel manual quando o lead antigo nao tem SDR', async () => {
  const { db, state } = createFakeDatabase({ routingMode: 'automatic_equal', sdrs: [{ id: 99, leadRoutingWeight: 1 }] })
  state.leads.push({ id: 7, companyId: 5, phone: '5511888000000', sdrId: null })
  state.conversations.push({ id: 8, companyId: 5, phone: '5511888000000', leadId: 7, assignedUserId: 17 })
  await processIncomingMessage({ companyId: 5, ownerId: 10, phone: '5511888000000', pushName: 'Existente', messageText: 'Oi', rawPayload: {}, origin: 'WhatsApp' }, db)
  assert.equal(state.leads[0].sdrId, null)
  assert.equal(state.conversations[0].assignedUserId, 17)
})

test('Coexistencia usa configuracao dedicada e recebe pelo pipeline oficial', async () => {
  process.env.META_APP_ID = 'meta-app-test'
  process.env.META_APP_SECRET = 'meta-secret-test'
  process.env.META_WHATSAPP_CONFIG_ID = 'cloud-config-id'
  process.env.META_WHATSAPP_COEXISTENCE_CONFIG_ID = 'coexistence-config-id'
  process.env.META_WHATSAPP_REDIRECT_URI = 'https://sellclin.test/api/whatsapp/meta/callback'
  process.env.JWT_SECRET = 'jwt-secret-for-whatsapp-tests'

  const connectUrl = new URL(buildMetaConnectUrl(8, 21, 'coexistence'))
  assert.equal(connectUrl.searchParams.get('config_id'), 'coexistence-config-id')
  assert.equal(connectUrl.searchParams.get('override_default_response_type'), 'true')
  assert.deepEqual(JSON.parse(connectUrl.searchParams.get('extras') || '{}'), {
    setup: {},
    featureType: 'whatsapp_business_app_onboarding',
    sessionInfoVersion: '3',
    version: 'v3',
  })

  const stateToken = connectUrl.searchParams.get('state')
  assert.ok(stateToken)
  assert.deepEqual(verifyMetaState(stateToken), {
    companyId: 8,
    userId: 21,
    officialMode: 'coexistence',
  })

  const { db, state } = createFakeDatabase()
  await handleMetaMessages(
    metaInboundPayload('wamid.coexistence-1', 'Mensagem pelo numero coexistente'),
    { id: 8, ownerId: 21, name: 'Clinica Coexistencia' },
    db,
  )

  assert.equal(state.leads.length, 1)
  assert.equal(state.leads[0].companyId, 8)
  assert.equal(state.messages[0].content, 'Mensagem pelo numero coexistente')
})

test('WhatsApp Oficial baixa e vincula a midia recebida a mensagem', async () => {
  const { db, state } = createFakeDatabase()
  const requestedMedia: RecordData[] = []

  await handleMetaMessages(
    metaInboundImagePayload('wamid.official-image-1'),
    { id: 5, ownerId: 10, name: 'Clinica Oficial' },
    db,
    {
      resolveMedia: async (input) => {
        requestedMedia.push(input)
        return {
          mediaUrl: 'https://sellclin.test/uploads/media/5/image.jpg',
          mediaType: 'image',
          mimeType: 'image/jpeg',
          size: 1024,
        }
      },
    },
  )

  assert.deepEqual(requestedMedia, [{
    companyId: 5,
    mediaId: 'meta-media-1',
    mediaType: 'image',
    declaredMimeType: 'image/jpeg',
    providerMediaType: 'image',
  }])
  assert.equal(state.messages.length, 1)
  assert.equal(state.messages[0].content, 'Foto recebida')
  assert.equal(state.messages[0].rawJson.mediaUrl, 'https://sellclin.test/uploads/media/5/image.jpg')
  assert.equal(state.messages[0].rawJson.mediaType, 'image')
})

test('WhatsApp Oficial salva figurinha como imagem sem perder o tipo original', async () => {
  const { db, state } = createFakeDatabase()

  await handleMetaMessages(
    metaStickerPayload('wamid.official-sticker-1'),
    { id: 5, ownerId: 10, name: 'Clinica Oficial' },
    db,
    {
      resolveMedia: async () => ({
        mediaUrl: 'https://sellclin.test/uploads/media/5/sticker.webp',
        mediaType: 'image',
        mimeType: 'image/webp',
        size: 512,
      }),
    },
  )

  assert.equal(state.messages.length, 1)
  assert.equal(state.messages[0].rawJson.providerMediaType, 'sticker')
  assert.equal(state.messages[0].rawJson.isSticker, true)
})

test('Coexistencia salva mensagem enviada pelo celular apenas uma vez', async () => {
  const { db, state } = createFakeDatabase()
  const payload = metaMessageEchoPayload('wamid.coexistence-echo-1')
  const company = { id: 8, ownerId: 21, name: 'Clinica Coexistencia' }

  await handleMetaMessages(payload, company, db)
  await handleMetaMessages(payload, company, db)

  assert.equal(state.leads.length, 1)
  assert.equal(state.messages.length, 1)
  assert.equal(state.messages[0].sender, 'profissional')
  assert.equal(state.messages[0].content, 'Mensagem enviada pelo celular')
  assert.equal(state.messages[0].deliveryStatus, 'sent')
  assert.ok(state.messages[0].sentAt instanceof Date)
  assert.equal(state.activities.length, 0)
})

test('Coexistencia salva mensagem enviada pelo celular com recipient_id', async () => {
  const { db, state } = createFakeDatabase()
  const payload = metaMessageEchoRecipientPayload('wamid.coexistence-echo-recipient-1')
  const company = { id: 8, ownerId: 21, name: 'Clinica Coexistencia' }

  await handleMetaMessages(payload, company, db)

  assert.equal(state.leads.length, 1)
  assert.equal(state.leads[0].phone, '5511999990001')
  assert.equal(state.messages.length, 1)
  assert.equal(state.messages[0].sender, 'profissional')
  assert.equal(state.messages[0].content, 'Mensagem enviada pelo celular via recipient_id')
  assert.equal(state.messages[0].deliveryStatus, 'sent')
})

test('WhatsApp Oficial salva avatar quando o payload do contato traz foto', async () => {
  const { db, state } = createFakeDatabase()

  await handleMetaMessages(
    metaInboundPayloadWithAvatar('wamid.official-avatar-1', 'Oi'),
    { id: 5, ownerId: 10, name: 'Clinica Oficial' },
    db,
  )

  assert.equal(state.leads.length, 1)
  assert.equal(state.leads[0].avatar, 'https://cdn.test/avatar.jpg')
})

test('Coexistencia tenta novamente um webhook que falhou antes de salvar a mensagem', async () => {
  const { db, state } = createFakeDatabase({ failFirstMessageCreate: true })
  const payload = metaInboundPayload('wamid.coexistence-retry', 'Mensagem precisa chegar')
  const company = { id: 8, ownerId: 21, name: 'Clinica Coexistencia' }

  await handleMetaMessages(payload, company, db)
  assert.equal(state.webhookEvents[0].status, 'pending')
  assert.equal(state.leads.length, 0)
  assert.equal(state.messages.length, 0)

  await processMetaInbox(db, { now: new Date(Date.now() + 20_000) })

  assert.equal(state.messages.length, 1)
  assert.equal(state.messages[0].content, 'Mensagem precisa chegar')
  assert.equal(state.webhookEvents[0].status, 'processed')
  assert.equal(state.webhookEvents[0].attempts, 2)
})

test('Coexistencia habilitada libera conexao sem allowlist de teste', async () => {
  const { isCoexistenceAllowed } = await import('./whatsapp-connections.js')

  process.env.WHATSAPP_COEXISTENCE_ENABLED = 'true'
  delete process.env.WHATSAPP_COEXISTENCE_RESTRICT_EMAILS
  delete process.env.WHATSAPP_COEXISTENCE_TEST_EMAILS

  assert.equal(isCoexistenceAllowed('cliente@sellclin.test'), true)

  process.env.WHATSAPP_COEXISTENCE_RESTRICT_EMAILS = 'true'
  process.env.WHATSAPP_COEXISTENCE_TEST_EMAILS = 'igormello403@gmail.com'

  assert.equal(isCoexistenceAllowed('cliente@sellclin.test'), false)
  assert.equal(isCoexistenceAllowed('igormello403@gmail.com'), true)
})

test('WhatsApp Nao Oficial cria lead e ignora mensagem repetida', async () => {
  const { db, state } = createFakeDatabase()
  const payload = {
    event: 'message',
    message: {
      id: 'unofficial-message-1',
      chatid: '5511988880002@s.whatsapp.net',
      senderName: 'Lead Nao Oficial',
      text: 'Gostaria de saber os valores',
      fromMe: false,
      isGroup: false,
    },
  }
  const company = { id: 9, ownerId: 30, name: 'Clinica Nao Oficial' }

  const firstResult = await handleUazapiPayload(payload, company, db)
  const retryResult = await handleUazapiPayload(payload, company, db)

  assert.ok('action' in firstResult)
  assert.ok('action' in retryResult)
  assert.equal(firstResult.action, 'created')
  assert.equal(retryResult.action, 'duplicate_message')
  assert.equal(state.leads.length, 1)
  assert.equal(state.leads[0].phone, '5511988880002')
  assert.equal(state.leads[0].status, 'prospect_lead')
  assert.equal(state.conversations.length, 1)
  assert.equal(state.messages.length, 1)
  assert.equal(state.activities.length, 1)
})

test('WhatsApp Nao Oficial salva mensagem enviada pelo celular e ignora eco da API', async () => {
  const { db, state } = createFakeDatabase()
  const company = { id: 9, ownerId: 30, name: 'Clinica Nao Oficial' }
  const sentFromPhone = {
    event: 'message',
    message: {
      id: 'unofficial-phone-message-1',
      chatid: '5511988880002@s.whatsapp.net',
      senderName: 'Lead Nao Oficial',
      text: 'Mensagem enviada no aparelho',
      fromMe: true,
      isGroup: false,
    },
  }
  const sentByApi = {
    ...sentFromPhone,
    message: { ...sentFromPhone.message, id: 'unofficial-api-message-1', wasSentByApi: true },
  }

  await handleUazapiPayload(sentFromPhone, company, db)
  const apiResult = await handleUazapiPayload(sentByApi, company, db)

  assert.equal(state.messages.length, 1)
  assert.equal(state.messages[0].sender, 'profissional')
  assert.equal(apiResult.reason, 'sent_by_api')
})

test('WhatsApp Oficial baixa PDF e preserva o tipo para o workflow', async () => {
  const { db, state } = createFakeDatabase()
  const payload: any = metaInboundImagePayload('wamid.pdf-1')
  const message = payload.entry[0].changes[0].value.messages[0]
  delete message.image
  message.type = 'document'
  message.document = { id: 'pdf-media-1', mime_type: 'application/pdf', caption: 'Meu documento' }
  const requested: any[] = []
  await handleMetaMessages(payload, { id: 5, ownerId: 10, name: 'Clinica' }, db, {
    resolveMedia: async input => {
      requested.push(input)
      return { mediaUrl: '/uploads/media/5/document.pdf', mediaType: 'document', mimeType: 'application/pdf', size: 512 }
    },
  })
  assert.equal(requested[0].mediaType, 'document')
  assert.equal(requested[0].mediaId, 'pdf-media-1')
  assert.equal(state.messages[0].rawJson.mediaType, 'document')
  assert.equal(state.messages[0].rawJson.mediaUrl, '/uploads/media/5/document.pdf')
})

test('Coex identifica antes e depois da mensagem, preserva edições e processa remoções sem apagar dados', async () => {
  const { db, state } = createFakeDatabase()
  const scope = { companyId: 5, phoneNumberId: 'meta-phone-1', wabaId: '1234' }
  db.metaCompanies.set(5, { ...metaClinic, isActive:true, metaPhoneNumberId:scope.phoneNumberId, metaWabaId:scope.wabaId })
  const rows: any[] = []
  db.whatsAppConnection = { findFirst: async ({where}:any) => matches(scope, {companyId:where.companyId, wabaId:where.wabaId}) ? {} : null }
  db.whatsAppContactSync = { upsert: async () => ({}) }
  db.whatsAppContact = {
    findUnique: async ({where}:any) => rows.find(c => matches(c,where.companyId_phoneNumberId_wabaId_contactKey)),
    create: async ({data}:any) => rows.push({id:rows.length+1,...data}),
    findMany: async ({where}:any) => rows.filter(c => matches(c,where)),
    updateMany: async ({where,data}:any) => { Object.assign(rows.find(c => c.id === where.id),data); return {count:1} },
  }
  db.lead.findMany = async ({where}:any) => state.leads.filter(c => matches(c,where))
  db.lead.updateMany = async ({where,data}:any) => {
    const l = state.leads.find(c => c.id === where.id && c.name === where.name && c.companyId === where.companyId)
    if (l) Object.assign(l,data)
    return {count:l ? 1 : 0}
  }
  async function sync(name:string,timestamp:number) {
    const payload = {entry:[{id:scope.wabaId,changes:[{field:'smb_app_state_sync',value:{
      metadata:{phone_number_id:scope.phoneNumberId}, state_sync:[{type:'contact',action:name?'add':'remove',
        metadata:{timestamp},contact:{phone_number:contactInput.phone,full_name:name}}]
    }}]}]}
    const result = await enqueueMeta(payload,metaClinic,db)
    await processMetaInbox(db,{lane:'contacts'})
    return result.accepted
  }
  assert.equal(await sync('Maria',100),1)
  assert.equal(await sync('Maria',100),0)
  assert.equal(state.leads.length,0)
  await processOutgoingMessage({...contactInput,contactScope:scope, origin:'Campanha WhatsApp Meta'},db)
  assert.equal(state.leads[0].name,'Maria')
  await sync('Maria Silva',102)
  await sync('Maria antiga',101)
  assert.equal(state.leads[0].name,'Maria Silva')
  state.leads[0].name = 'Manual'
  await sync('Maria atualizada',103)
  await sync('',104)
  assert.equal(state.leads[0].name,'Manual')
  assert.equal(rows[0].name,null)
  assert.equal(state.conversations.length,1)
  assert.equal(state.messages.length,1)
})

test('migração de identidade é aditiva e repetível', async () => {
  const sql = await readFile('database/patches/20261214-whatsapp-contact-identity.sql','utf8')
  const pg = new PGlite()
  try {
    await pg.exec("CREATE TABLE leads (name text); INSERT INTO leads VALUES ('Ana');")
    await pg.exec(sql)
    await pg.exec(sql)
    assert.deepEqual((await pg.query('SELECT * FROM leads')).rows,[{name:'Ana',contact_identity:null}])
  } finally { await pg.close() }
})
