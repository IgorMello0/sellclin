import { useState } from 'react'
import { format, isSameDay, parseISO } from 'date-fns'
import { Link } from 'react-router-dom'
import { ArrowDownToLine } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { googleCalendarApi, type GoogleCalendarImportPreview, type GoogleCalendarImportResult } from '@/lib/api'

function eventTime(startTime: string, endTime: string) {
  const start = parseISO(startTime)
  const end = parseISO(endTime)
  return `${format(start, 'dd/MM/yyyy HH:mm')} – ${format(end, isSameDay(start, end) ? 'HH:mm' : 'dd/MM/yyyy HH:mm')}`
}

export function GoogleCalendarImport({ disabled }: { disabled: boolean }) {
  const [open, setOpen] = useState(false)
  const [preview, setPreview] = useState<GoogleCalendarImportPreview>()
  const [selected, setSelected] = useState<string[]>([])
  const [specialist, setSpecialist] = useState('')
  const [loading, setLoading] = useState(false)
  const [importing, setImporting] = useState(false)
  const [error, setError] = useState('')
  const [results, setResults] = useState<GoogleCalendarImportResult[]>([])
  const [agendaLink, setAgendaLink] = useState('/agenda')

  async function openImport() {
    setOpen(true)
    setPreview(undefined)
    setSelected([])
    setSpecialist('')
    setResults([])
    setError('')
    setLoading(true)
    try {
      const response = await googleCalendarApi.previewImport()
      if (!response.success || !response.data) throw new Error(response.error?.message || 'Não foi possível consultar o Google.')
      setPreview(response.data)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Não foi possível consultar o Google.')
    } finally {
      setLoading(false)
    }
  }

  async function importSelection() {
    if (!preview || !selected.length || !specialist || importing) return
    setImporting(true)
    setError('')
    setResults([])
    try {
      const response = await googleCalendarApi.importAppointments({
        source: preview.source, eventIds: selected, specialistId: specialist === 'owner' ? null : Number(specialist),
      })
      if (!response.success || !response.data) throw new Error(response.error?.message || 'Não foi possível importar as consultas.')
      setResults(response.data.results)
      const importedIds = new Set(response.data.results.filter(row => row.status === 'imported').map(row => row.id))
      const firstImported = preview.events.find(event => importedIds.has(event.id))
      if (firstImported) {
        const params = new URLSearchParams({ data: format(parseISO(firstImported.startTime), 'yyyy-MM-dd') })
        if (specialist !== 'owner') params.set('especialista', specialist)
        setAgendaLink(`/agenda?${params}`)
      }
      const completed = new Set(response.data.results.filter(row => row.status === 'imported' || row.status === 'duplicate').map(row => row.id))
      setPreview({ ...preview, events: preview.events.filter(event => !completed.has(event.id)) })
      setSelected(selected.filter(id => !completed.has(id)))
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Não foi possível importar as consultas.')
    } finally {
      setImporting(false)
    }
  }

  const imported = results.filter(row => row.status === 'imported').length
  const duplicates = results.filter(row => row.status === 'duplicate').length
  const messages = new Map(results.map(row => [row.id, row.message]))

  return (
    <>
      <Button onClick={openImport} disabled={disabled} className="w-full font-bold">
        <ArrowDownToLine size={16} className="mr-2" /> Importar do Google
      </Button>
      <Dialog open={open} onOpenChange={next => { if (!loading && !importing) setOpen(next) }}>
        <DialogContent role="dialog" aria-modal="true" aria-labelledby="google-import-title" className="sm:max-h-[85dvh]">
          <DialogTitle id="google-import-title">Importar consultas do Google</DialogTitle>
          {loading && <p role="status" className="text-sm text-slate-600">Buscando eventos dos próximos 30 dias…</p>}
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
          {!!results.length && (
            <div role="status" className="text-sm text-slate-700">
              <p>{imported === 1 ? '1 consulta importada.' : `${imported} consultas importadas.`}</p>
              {!!duplicates && <p>{duplicates} já constavam na agenda.</p>}
              {!!imported && <Link to={agendaLink} className="font-semibold underline">Abrir Agenda</Link>}
            </div>
          )}
          {preview?.events.length === 0 && !results.length && <p className="text-sm text-slate-600">Nenhum evento com horário para importar nos próximos 30 dias.</p>}
          {!!preview?.events.length && (
            <>
              <p className="text-sm text-slate-600">Selecione as consultas dos próximos 30 dias que devem entrar na agenda da clínica.</p>
              <label className="grid gap-1.5 text-sm font-medium">
                Agenda de destino
                <select value={specialist} onChange={event => setSpecialist(event.target.value)} disabled={importing}
                  className="min-h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm">
                  <option value="">Selecione o responsável</option>
                  <option value="owner">Titular da clínica</option>
                  {preview.specialists.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </label>
              <div className="max-h-[45dvh] divide-y overflow-y-auto rounded-lg border border-slate-200">
                {preview.events.map(event => (
                  <label key={event.id} className="flex cursor-pointer items-start gap-3 px-3 py-2.5 text-sm">
                    <input type="checkbox" checked={selected.includes(event.id)} disabled={importing || (selected.length >= 25 && !selected.includes(event.id))}
                      onChange={change => setSelected(ids => change.target.checked ? [...ids, event.id] : ids.filter(id => id !== event.id))}
                      className="mt-1 size-4 shrink-0" />
                    <span className="min-w-0">
                      <span className="block break-words font-semibold">{event.title}</span>
                      <span className="text-slate-600">{eventTime(event.startTime, event.endTime)}</span>
                      {messages.get(event.id) && <span className="block text-red-700">{messages.get(event.id)}</span>}
                    </span>
                  </label>
                ))}
              </div>
              <Button onClick={importSelection} disabled={importing || !selected.length || !specialist}>
                {importing ? 'Importando…' : `Importar selecionados (${selected.length})`}
              </Button>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}
