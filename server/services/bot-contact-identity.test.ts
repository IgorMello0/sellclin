import { expect, it, vi } from 'vitest'
import { canName, matching, patientName, lookupName, storeChange, startContactSync, parseChange } from './contact-identity.js'
import { recoverContacts } from './contact-recovery.js'
import { readContacts } from '../../src/lib/contact-file'
import { contactDisplay } from '../../src/lib/contact-display'

const scope = {companyId:1,phoneNumberId:'id',wabaId:'waba'}
const phone = '5517988887777'
const lead = {id:2,companyId:1,name:'Contato WhatsApp',phone,updatedAt:new Date(),contactIdentity:null}
it('identifica um celular sem nono dígito, prioriza o exato e preserva DDD e fixo', () => {
  const other = {phone:'1788887777'}
  expect(matching(phone,[other])).toEqual([other])
  expect(matching(phone,[lead,other])).toEqual([lead])
  expect(matching(phone,[{phone:'1888887777'}])).toEqual([])
  expect(matching('1733334444',[{phone:'17933334444'}])).toEqual([])
  expect(contactDisplay(lead.name,phone)).toBe('(17) 98888-7777')
  expect(contactDisplay('Ana',phone)).toBe('Ana')
})
it('confirma o próprio nome no texto do paciente', () => {
  expect(patientName('Ana Maria','Meu nome é Ana Maria.')).toBe('Ana Maria')
  expect(patientName('Ana','Ana','Como posso te chamar?')).toBe('Ana')
  expect(patientName('Ana','Minha filha é Ana')).toBe('')
  expect(patientName('Ana','Ana','Qual o seu nome e o da sua filha?')).toBe('')
  expect(patientName('Ana','Meu nome é Bia')).toBe('')
  expect(patientName('Sim','sim','Qual o seu nome?')).toBe('')
})
it('respeita prioridade, data e edição manual mesmo sem origem', () => {
  const c = {source:'patient' as const,name:'Ana',at:200}
  const named = {...lead,contactIdentity:c,name:c.name}
  expect(canName(lead,c)).toBe(true)
  expect(canName(named,{...c,source:'profile',name:'Bia',at:300})).toBe(false)
  expect(canName(named,{...c,name:'Bia',at:100})).toBe(false)
  expect(canName(named,{...c,source:'directory',name:'Bia'})).toBe(true)
  expect(canName({...lead,name:'Maria'},c)).toBe(false)
  expect(canName({...lead,contactIdentity:{source:'manual'}},c)).toBe(false)
  expect(canName({...named,name:'Equipe'},c)).toBe(false)
})
it('separa contatos por clínica e conexão e aceita identificador sem telefone',async () => {
  const item = parseChange({action:'add',type:'contact',metadata:{timestamp:'100'},contact:{user_id:'A.123',full_name:'Ana'}})
  expect(item?.key).toBe('id:A.123')
  const findMany = vi.fn().mockResolvedValue([{name:'Ana',userId:item?.userId,contactKey:item?.key,changedAt:new Date()}])
  expect((await lookupName({whatsAppContact:{findMany}} as any,scope,phone,'A.123'))?.name).toBe('Ana')
  expect(findMany.mock.calls[0][0].where).toMatchObject(scope)
})
it('faz uma única solicitação de sincronização e registra falhas',async () => {
  const sync = {createMany:vi.fn().mockResolvedValueOnce({count:1}).mockResolvedValue({count:0}),updateMany:vi.fn()}
  const request = vi.fn().mockRejectedValue(new Error())
  for (let i=0;i<2;i++) await startContactSync({whatsAppContactSync:sync} as any,scope,request)
  expect(request).toHaveBeenCalledTimes(1)
  expect(sync.updateMany).toHaveBeenCalledWith(expect.objectContaining({data:{status:'failed'}}))
})
it('importa apenas após aprovação e preserva vínculos do lead',async () => {
  const rows = readContacts('Nome;Telefone\nMaria;(17) 98888-7777\nAna;17988887778')
  expect(readContacts('BEGIN:VCARD\nFN:Maria\nTEL;TYPE=CELL:(17) 98888-7777\nEND:VCARD')).toEqual(rows.slice(0,1))
  const none = async () => []
  const db:any = {lead:{findMany:async()=>[lead],updateMany:vi.fn().mockResolvedValue({count:1})},
    client:{findMany:none},botSession:{findMany:none},$queryRaw:async()=>[{phone,name:'Perfil',at:new Date(1000)}],
    whatsAppContact:{findMany:none,createMany:vi.fn()}}
  const preview = await recoverContacts(db,scope,rows)
  expect(preview).toMatchObject({total:1,found:1,imported:2})
  expect(db.whatsAppContact.createMany).not.toHaveBeenCalled()
  expect(db.lead.updateMany).not.toHaveBeenCalled()
  if (!('token' in preview)) throw Error()
  await expect(recoverContacts(db,scope,[],String(preview.token))).rejects.toThrow('stale_preview')
  await recoverContacts(db,scope,rows,String(preview.token))
  expect(db.whatsAppContact.createMany).toHaveBeenCalledTimes(1)
  expect(db.lead.updateMany.mock.calls[0][0].data).toEqual({name:'Maria',contactIdentity:expect.objectContaining({source:'directory'})})
  expect(await recoverContacts(db,scope,[...rows,{phone,name:'Outra'}])).toMatchObject({ambiguous:1,found:0})
})

it('mantém o vínculo com o contato importado quando a Meta acrescenta o identificador', async () => {
  const entry = { id: 3, phone, name:'Ana', changedAt:new Date(0), contactKey:'tel:'+phone }
  const updateMany = vi.fn().mockResolvedValue({count:1})
  const db:any = {whatsAppContact:{findUnique:async()=>null,findMany:async()=>[entry],updateMany},
    lead:{findMany:async()=>[]}}
  await storeChange(db,scope,{phone,userId:'id1',key:'id:id1',name:'Ana Maria',at:100})
  expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({userId:'id1',name:'Ana Maria'})}))
})

it('separa a revisão de números semelhantes e nunca cria leads na recuperação',async () => {
  const db:any = {lead:{findMany:async()=>[lead,{...lead,id:3,phone:'1788887777'}]},
    client:{findMany:async()=>[]},botSession:{findMany:async()=>[]},$queryRaw:async()=>[],whatsAppContact:{findMany:async()=>[]}}
  expect(await recoverContacts(db,scope,[])).toMatchObject({found:0,ambiguous:2,review:[phone,'1788887777']})
})
