import { contactDisplay } from '@/lib/contact-display'
import { useEffect, useState } from 'react'
import { whatsappMetaApi } from '@/lib/api'
import { readContacts } from '@/lib/contact-file'
import { Button } from '@/components/ui/button'

export function ContactSync() {
  const [status,setStatus] = useState('')
  const [rows,setRows] = useState<ReturnType<typeof readContacts>>([])
  const [report,setReport] = useState<{ total:number; found:number; ambiguous:number; missing:number; imported:number; skipped:number; review:string[]; token?:string }>()
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  useEffect(() => {
    let live = true
    whatsappMetaApi.contacts().then(r => { if (live) setStatus(r.data?.status || 'unknown') })
      .catch(() => { if (live) setStatus('unknown') })
    return () => { live = false }
  }, [])
  async function run(token?:string) {
    setBusy(true)
    setError('')
    try {
      const result = await whatsappMetaApi.recover(rows,token)
      if (!result.success || !result.data) throw new Error(result.error?.message || 'Tente novamente.')
      setReport(result.data)
    } catch (e) {
      setReport(undefined)
      setError(e instanceof Error ? e.message : 'Gere uma nova prévia.')
    } finally { setBusy(false) }
  }
  return <section className="rounded-xl border p-4 text-sm space-y-2">
    <p role="status" className="font-semibold">{status === 'received' ? 'Contatos sincronizados' :
      ['requesting','requested'].includes(status) ? 'Aguardando contatos do WhatsApp' : 'Identificação de contatos'}</p>
    <p className="text-muted-foreground">{status === 'received' ? 'Os nomes salvos no WhatsApp ajudam a identificar seus pacientes.' :
      'Se faltarem nomes, recupere os dados disponíveis ou importe a agenda do celular.'}</p>
    <details>
      <summary className="cursor-pointer font-medium">Recuperar nomes ou importar contatos</summary>
      <div className="mt-3 space-y-3">
        <p>Confira a prévia antes de aplicar. Os nomes editados pela equipe serão mantidos. A importação não cria leads.</p>
        <label className="block">Arquivo opcional • CSV com Nome e Telefone ou vCard
          <input type="file" accept=".csv,.vcf,.vcard" disabled={busy} className="block mt-2 max-w-full" onChange={async e => {
            const file = e.target.files?.[0]
            setRows([]); setReport(undefined); setError('')
            if (!file) return
            const input = e.currentTarget
            setBusy(true)
            try {
              if (file.size > 2000000) throw new Error('Use um arquivo de até 2 MB.')
              setRows(readContacts(await file.text()))
            } catch (err) { setError(err instanceof Error ? err.message : 'Arquivo inválido.'); input.value = '' }
            finally { setBusy(false) }
          }}/>
        </label>
        {error && <p role="alert" className="text-red-700">{error}</p>}
        {report && <div role="status">
          <strong>{report.token ? 'Prévia' : 'Atualização concluída'}</strong>
          <p>{report.total} sem identificação · {report.found} nomes encontrados · {report.ambiguous} para revisar · {report.missing} sem nome disponível</p>
          {!!rows.length && <p>{report.imported} contatos do arquivo · {report.skipped} ignorados</p>}
          {!!report.review.length && <p>Telefones para conferir (até 50) — {report.review.map(phone => contactDisplay(null, phone)).join(' · ')}</p>}
        </div>}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy} onClick={() => run()}>{busy ? 'Aguarde…' : 'Ver prévia'}</Button>
          {report?.token && report.found + report.imported > 0 &&
            <Button disabled={busy} onClick={() => run(report.token)}>Aplicar alterações</Button>}
        </div>
      </div>
    </details>
  </section>
}
