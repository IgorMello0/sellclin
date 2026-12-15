import { useState } from 'react'
import { appointmentsApi } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { clinicBookingRulesSchema, defaultPeriods } from '../../server/services/clinic-booking-rules'
import AgendaSetup, { type BookingSetup } from './AgendaSetup'

export default function AgendaRulesDialog({ businessHours }: { businessHours: { openHour: string; closeHour: string } }) {
  const [open, setOpen] = useState(false)
  const [setup, setSetup] = useState<BookingSetup | null>(null)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [advancedRules, setAdvancedRules] = useState<string | null>(null)

  function editRules(rules: BookingSetup['rules']) {
    setSetup(current => current && { ...current, rules })
    setDirty(true)
    setSaved(false)
    setError('')
  }

  async function load() {
    setBusy(true)
    setError('')
    setSetup(null)
    setSaved(false)
    try {
      const result = await appointmentsApi.getBookingSetup()
      if (!result.success) throw new Error(result.error?.message)
      const data = result.data as BookingSetup
      const rules: BookingSetup['rules'] = data.rules ? { ...data.rules } : {
        timezone: 'America/Sao_Paulo', periods: defaultPeriods, specialists: [], services: [], holidays: [], blocks: [],
      }
      if (data.soleProvider && data.soleProvider.id !== rules.ownerSchedule?.professionalId) {
        rules.ownerSchedule = {
          professionalId: data.soleProvider.id, days: [1, 2, 3, 4, 5],
          includeUnlisted: !data.rules || (!rules.specialists.length && !rules.services.length),
        }
        setDirty(true)
      }
      setSetup({ ...data, rules })
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Não foi possível carregar os horários da clínica.')
    } finally {
      setBusy(false)
    }
  }

  async function save() {
    if (!setup || busy || !dirty || advancedRules !== null) return
    if (setup.rules.ownerSchedule && !setup.rules.ownerSchedule.days.length) {
      setError('Escolha pelo menos um dia de atendimento.')
      return
    }
    setBusy(true)
    setError('')
    try {
      const result = await appointmentsApi.saveBookingRules(setup.rules)
      if (!result.success) throw new Error(result.error?.message)
      setSetup({ ...setup, rules: result.data as BookingSetup['rules'] })
      setDirty(false)
      setSaved(true)
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Não foi possível salvar os horários.')
    } finally {
      setBusy(false)
    }
  }

  return <Dialog open={open} onOpenChange={next => {
    if (!next && (busy || ((dirty || advancedRules !== null) && !window.confirm('Descartar alterações nos horários?')))) return
    setOpen(next)
    setDirty(false)
    setAdvancedRules(null)
    if (next) void load()
  }}>
    <DialogTrigger asChild><Button variant="outline">Horários e disponibilidade</Button></DialogTrigger>
    <DialogContent className="max-h-[90dvh] max-w-3xl overflow-y-auto">
      <DialogHeader>
        <DialogTitle>Horários e disponibilidade</DialogTitle>
        <DialogDescription>
          A agenda da equipe e da assistente usa esta disponibilidade. Horário da clínica das {businessHours.openHour} às {businessHours.closeHour}.
        </DialogDescription>
      </DialogHeader>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {busy && !setup && <p role="status" className="text-sm text-muted-foreground">Carregando disponibilidade…</p>}
      {!busy && !setup && <Button variant="outline" onClick={() => void load()}>Tentar novamente</Button>}
      {setup && <>
        {advancedRules === null ? <>
          <AgendaSetup setup={setup} businessHours={businessHours} disabled={busy} changeRules={editRules} />
          <details className="rounded-lg border p-3">
            <summary className="cursor-pointer text-sm font-medium">Opções para o suporte</summary>
            <Button className="mt-2" variant="outline" size="sm" disabled={busy}
              onClick={() => setAdvancedRules(JSON.stringify(setup.rules, null, 2))}>Abrir editor técnico</Button>
          </details>
        </> : <div className="space-y-3">
          <label className="grid gap-2 text-sm">Regras da agenda em JSON
            <textarea className="min-h-64 rounded-md border bg-background p-3 font-mono" value={advancedRules} spellCheck={false} onChange={e => setAdvancedRules(e.target.value)} />
          </label>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => { setAdvancedRules(null); setError('') }}>Cancelar edição</Button>
            <Button onClick={() => {
              try {
                editRules(clinicBookingRulesSchema.parse(JSON.parse(advancedRules)))
                setAdvancedRules(null)
              } catch {
                setError('Confira o formato e os valores das regras da agenda.')
              }
            }}>Aplicar à agenda</Button>
          </div>
        </div>}
        <div className="sticky bottom-0 flex flex-wrap items-center justify-end gap-3 border-t bg-background py-3">
          {saved && <p role="status" className="text-sm">Disponibilidade salva.</p>}
          <Button disabled={!dirty || busy || advancedRules !== null} onClick={() => void save()}>{busy ? 'Salvando…' : 'Salvar disponibilidade'}</Button>
        </div>
      </>}
    </DialogContent>
  </Dialog>
}
