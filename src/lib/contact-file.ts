import Papa from 'papaparse'

export function readContacts(text: string) {
  const rows: {name:string; phone:string}[] = []
  if (/^BEGIN:VCARD/im.test(text)) {
    const cards = text.replace(/\r?\n[ \t]/g, '').match(/BEGIN:VCARD[\s\S]*?END:VCARD/gi) || []
    for (const card of cards) {
      const name = card.match(/^FN(?:;[^:\r\n]*)?:(.+)$/im)?.[1].replace(/\\([,;])/g, '$1').trim()
      for (const tel of card.matchAll(/^(?:item\d+\.)?TEL(?:;[^:\r\n]*)?:(?:tel:)?(.+)$/gim)) {
        if (name && !/ENCODING=QUOTED-PRINTABLE/i.test(card)) rows.push({ name, phone: tel[1].trim() })
      }
    }
  } else {
    const parsed = Papa.parse<string[]>(text, { skipEmptyLines: 'greedy' })
    const header = parsed.data.shift()?.map(s => s.trim().toLowerCase()) || []
    const n = header.findIndex(s => /^(nome|name|nome completo|full name)$/.test(s))
    const p = header.findIndex(s => /^(telefone|phone|celular|whatsapp|phone 1 - value)$/.test(s))
    if (n < 0 || p < 0 || parsed.errors.length) throw new Error('Use um CSV com as colunas Nome e Telefone.')
    for (const row of parsed.data) {
      if (row[n]?.trim() && row[p]?.trim()) rows.push({ name: row[n].trim(), phone: row[p].trim() })
    }
  }
  if (!rows.length || rows.length > 5000) throw new Error('Selecione um arquivo com 1 a 5.000 contatos com nome e telefone.')
  return rows
}
