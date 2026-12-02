import { useState } from 'react'
import { AlertCircle, CalendarDays, Clock, Plus, Trash2 } from 'lucide-react'
import { formatInTimeZone, fromZonedTime } from 'date-fns-tz'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { ClinicBookingRules } from '../../server/services/clinic-booking-rules'

export type BookingSetup = {
  services: { id: number; name: string; durationMinutes: number | null }[]
  specialists: { id: number; name: string }[]
  rules: ClinicBookingRules
}

const week = [[1, 'Segunda'], [2, 'Terça'], [3, 'Quarta'], [4, 'Quinta'], [5, 'Sexta'], [6, 'Sábado'], [0, 'Domingo']] as const
const periods = [['morning', 'Manhã'], ['afternoon', 'Tarde'], ['evening', 'Noite']] as const
type ServiceRule = ClinicBookingRules['services'][number]
type Hours = ClinicBookingRules['specialists'][number]['hours']
const minutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3))

export default function AgendaSetup({ setup, selected, changeSelected, changeRules, disabled, canSelect, needsRules, workingDays, changeWorkingDays }: {
  setup: BookingSetup
  selected: number[]
  changeSelected: (ids: number[]) => void
  changeRules: (rules: ClinicBookingRules) => void
  disabled: boolean
  canSelect: boolean
  needsRules: boolean
  workingDays: number[]
  changeWorkingDays?: (days: number[]) => void
}) {
  const [professional, setProfessional] = useState<number>()
  const [holiday, setHoliday] = useState('')
  const [block, setBlock] = useState({ start: '', end: '' })
  const [blockError, setBlockError] = useState('')
  const { rules, services, specialists } = setup
  const specialist = specialists.find(item => item.id === professional) ?? specialists[0]
  const hours = rules.specialists.find(item => item.specialistId === specialist?.id)?.hours ?? []

  function setHours(next: Hours) {
    if (!specialist) return
    changeRules({ ...rules, specialists: [
      ...rules.specialists.filter(item => item.specialistId !== specialist.id),
      { specialistId: specialist.id, hours: next },
    ] })
  }

  function setService(rule: ServiceRule) {
    const missing = rule.specialistIds.filter(id => !rules.specialists.some(item => item.specialistId === id))
    changeRules({
      ...rules,
      specialists: [...rules.specialists, ...missing.map(specialistId => ({ specialistId, hours: [] }))],
      services: [...rules.services.filter(item => item.serviceId !== rule.serviceId), rule],
    })
  }

  function addBlock() {
    const start = fromZonedTime(block.start, rules.timezone)
    const end = fromZonedTime(block.end, rules.timezone)
    if (!(start < end) || [start, end].some((date, index) =>
      formatInTimeZone(date, rules.timezone, "yyyy-MM-dd'T'HH:mm") !== [block.start, block.end][index])) {
      setBlockError('Informe horários válidos, com o fim depois do início.')
      return
    }
    changeRules({ ...rules, blocks: [...rules.blocks, { start: start.toISOString(), end: end.toISOString() }] })
    setBlock({ start: '', end: '' })
    setBlockError('')
  }

  return <div className="space-y-6">
    <fieldset className="space-y-3" disabled={disabled}>
      <legend className="mb-2 font-semibold">Serviços que a assistente pode agendar</legend>
      {!services.length && <p className="text-sm text-muted-foreground">Nenhum serviço ativo. Cadastre os serviços nas configurações da clínica.</p>}
      {!canSelect && <p className="text-sm text-muted-foreground">Conecte a assistente para escolher os serviços que ela pode oferecer.</p>}
      {canSelect && !selected.length && <p className="text-sm text-muted-foreground">Nenhum serviço será oferecido no atendimento automático.</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        {services.map(service => {
          const rule = rules.services.find(item => item.serviceId === service.id) ?? { serviceId: service.id, specialistIds: [] }
          const linked = specialists.filter(item => rule.specialistIds.includes(item.id))
          const duration = service.durationMinutes ?? 0
          const eligible = linked.some(item => rules.specialists.some(schedule => schedule.specialistId === item.id &&
            schedule.hours.some(({ weekday, time }) => {
              const windows = rule.hours ?? [{ weekday, time }]
              return workingDays.includes(weekday) && windows.some(window => window.weekday === weekday &&
                Math.min(minutes(time.end), minutes(window.time.end)) - Math.max(minutes(time.start), minutes(window.time.start)) >= duration)
            })))
          const issue = duration < 5 || duration > 480 ? 'Confira a duração no cadastro do serviço'
            : needsRules && !linked.length ? 'Vincule pelo menos um profissional'
            : needsRules && !eligible ? 'Cadastre horários que comportem a duração do serviço' : ''
          return <div key={service.id} className="space-y-2 rounded-xl border bg-card p-4">
            <label className="flex min-h-10 items-center gap-3 text-sm">
              <input type="checkbox" className="size-4 shrink-0 accent-primary" disabled={!canSelect} checked={selected.includes(service.id)}
                onChange={e => changeSelected(e.target.checked ? [...selected, service.id] : selected.filter(id => id !== service.id))} />
              <span className="font-semibold">{service.name}</span>
              {duration > 0 && <span className="ml-auto flex shrink-0 items-center gap-1 text-xs text-muted-foreground"><Clock className="size-3.5" />{duration} min</span>}
            </label>
            {linked.length > 0 && <p className="text-sm text-muted-foreground">{linked.map(item => item.name).join(', ')}</p>}
            {issue && <p className="flex items-start gap-2 text-sm text-amber-800 dark:text-amber-300"><AlertCircle className="mt-0.5 size-4 shrink-0" />{issue}</p>}
            {rule.eligibility && <p className="text-sm text-muted-foreground">A partir de {rule.eligibility.minimumAge} anos{rule.eligibility.guardianForMinors ? ' · Menores precisam de acompanhante' : ''}</p>}
            <details>
              <summary className="cursor-pointer py-2 text-sm font-medium">Vincular profissionais</summary>
              {specialists.map(item => <label key={item.id} className="flex min-h-10 items-center gap-3 text-sm">
                <input type="checkbox" className="size-4 accent-primary" checked={rule.specialistIds.includes(item.id)}
                  onChange={e => setService({ ...rule, specialistIds: e.target.checked ? [...rule.specialistIds, item.id] : rule.specialistIds.filter(id => id !== item.id) })} />
                {item.name}
              </label>)}
              {!specialists.length && <p className="text-sm text-muted-foreground">Cadastre um especialista nas configurações da clínica.</p>}
            </details>
          </div>
        })}
      </div>
    </fieldset>
    <fieldset className="space-y-3" disabled={disabled}>
      <legend className="mb-2 font-semibold">Escala semanal</legend>
      {changeWorkingDays && <div className="space-y-2 rounded-lg border p-3">
        <p className="text-sm font-medium">Dias em que a assistente pode oferecer horários</p>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {week.map(([day, label]) => <label key={day} className="flex min-h-9 items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-primary" checked={workingDays.includes(day)} onChange={e =>
              changeWorkingDays(e.target.checked ? [...workingDays, day] : workingDays.filter(item => item !== day))} />{label}
          </label>)}
        </div>
        {!workingDays.length && <p className="text-sm text-destructive">Escolha pelo menos um dia de atendimento.</p>}
      </div>}
      {specialist ? <>
        <label className="grid gap-2 text-sm">Profissional
          <select className="min-h-11 rounded-md border bg-background px-3" value={specialist.id} onChange={e => setProfessional(Number(e.target.value))}>
            {specialists.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <div className="grid gap-2 sm:grid-cols-2">
          {week.map(([day, label]) => <div className="space-y-2 rounded-lg border p-3" key={day}>
            <div className="flex items-center justify-between gap-2">
              <p className="flex items-center gap-2 text-sm font-medium"><CalendarDays className="size-4 text-muted-foreground" />{label}</p>
              <Button size="sm" variant="ghost" className="min-h-10" aria-label={`Adicionar horário de ${label}`}
                onClick={() => setHours([...hours, { weekday: day, time: { start: '09:00', end: '17:00' } }])}><Plus className="mr-1 size-4" />Horário</Button>
            </div>
            {!hours.some(item => item.weekday === day) && <p className="text-sm text-muted-foreground">Sem atendimento</p>}
            {hours.map((item, index) => item.weekday === day && <div key={index} className="flex flex-wrap items-end gap-2">
              {(['start', 'end'] as const).map(key => <label className="grid min-w-20 flex-1 gap-1 text-xs" key={key}>{key === 'start' ? 'Início' : 'Fim'}
                <Input type="time" className="min-h-10" value={item.time[key]} onChange={e => setHours(hours.map((entry, i) =>
                  i === index ? { ...entry, time: { ...entry.time, [key]: e.target.value } } : entry))} />
              </label>)}
              <Button className="min-h-10" variant="ghost" size="icon" aria-label={`Remover horário de ${label}`}
                onClick={() => setHours(hours.filter((_, i) => i !== index))}><Trash2 className="size-4" /></Button>
            </div>)}
          </div>)}
        </div>
      </> : <p className="text-sm text-muted-foreground">Cadastre um especialista para definir os horários.</p>}
    </fieldset>
    <fieldset className="space-y-3" disabled={disabled}>
      <legend className="mb-2 font-semibold">Feriados e dias sem atendimento</legend>
      <div className="flex flex-wrap gap-2">
        <Input aria-label="Data sem atendimento" type="date" className="min-h-11 w-auto" value={holiday} onChange={e => setHoliday(e.target.value)} />
        <Button variant="outline" className="min-h-11" disabled={!holiday || rules.holidays.includes(holiday)} onClick={() => {
          changeRules({ ...rules, holidays: [...rules.holidays, holiday].sort() })
          setHoliday('')
        }}>Adicionar data</Button>
      </div>
      {!!rules.holidays.length && <ul className="flex flex-wrap gap-2">{rules.holidays.map(date => <li key={date} className="flex items-center gap-2 rounded-md border pl-3 text-sm">
        {date.split('-').reverse().join('/')}
        <Button variant="ghost" size="icon" aria-label={`Remover dia ${date.split('-').reverse().join('/')}`}
          onClick={() => changeRules({ ...rules, holidays: rules.holidays.filter(day => day !== date) })}><Trash2 className="size-4" /></Button>
      </li>)}</ul>}
    </fieldset>
    <details className="rounded-lg border p-4">
      <summary className="cursor-pointer text-sm font-semibold">Períodos e bloqueios da agenda</summary>
      <div className="mt-4 space-y-5">
        <fieldset className="grid gap-3 sm:grid-cols-3" disabled={disabled}>
          <legend className="mb-2 text-sm font-semibold">Horários que a assistente considera manhã, tarde e noite</legend>
          {periods.map(([key, label]) => <fieldset key={key} className="flex flex-wrap gap-2 rounded-md border p-2">
            <legend className="px-1 text-sm">{label}</legend>
            {(['start', 'end'] as const).map(edge => <label key={edge} className="grid flex-1 gap-1 text-xs">
              {edge === 'start' ? 'Início' : 'Fim'}
              <Input type="time" value={rules.periods[key][edge]} onChange={e => changeRules({
                ...rules, periods: { ...rules.periods, [key]: { ...rules.periods[key], [edge]: e.target.value } },
              })} />
            </label>)}
          </fieldset>)}
        </fieldset>
        <fieldset className="space-y-3" disabled={disabled}>
          <legend className="mb-1 text-sm font-semibold">Bloqueios de horário</legend>
          <p className="text-sm text-muted-foreground">Use o horário local da clínica. Novos bloqueios aqui valem para toda a agenda.</p>
          <div className="flex flex-wrap items-end gap-2">
            {(['start', 'end'] as const).map(edge => <label key={edge} className="grid gap-1 text-xs">
              {edge === 'start' ? 'Início do bloqueio' : 'Fim do bloqueio'}
              <Input type="datetime-local" value={block[edge]} onChange={e => setBlock({ ...block, [edge]: e.target.value })} />
            </label>)}
            <Button variant="outline" disabled={!block.start || !block.end} onClick={addBlock}>Adicionar bloqueio</Button>
          </div>
          {blockError && <p role="alert" className="text-sm text-destructive">{blockError}</p>}
          {rules.blocks.map((item, index) => <div key={index} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-1 text-sm">
            <span>{formatInTimeZone(item.start, rules.timezone, 'dd/MM/yyyy HH:mm')} até {formatInTimeZone(item.end, rules.timezone, 'dd/MM/yyyy HH:mm')}
              {item.specialistId && ` · ${specialists.find(person => person.id === item.specialistId)?.name || 'Profissional específico'}`}
              {item.serviceId && ` · ${services.find(service => service.id === item.serviceId)?.name || 'Serviço específico'}`}
            </span>
            <Button variant="ghost" size="icon" aria-label="Remover bloqueio" onClick={() => changeRules({ ...rules, blocks: rules.blocks.filter((_, i) => i !== index) })}><Trash2 className="size-4" /></Button>
          </div>)}
        </fieldset>
      </div>
    </details>
  </div>
}
