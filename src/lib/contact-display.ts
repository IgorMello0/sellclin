export function contactDisplay(name?: string | null, phone?: string | null, alternate?: string | null) {
  for (const value of [name, alternate]) {
    const text = value?.trim()
    if (text && !/^contato whatsapp$/i.test(text)) return text
  }
  const digits = phone?.replace(/\D/g, '') || ''
  const local = digits.replace(/^55(?=\d{10,11}$)/, '')
  if (/^\d{10,11}$/.test(local) && (!phone?.startsWith('+') || digits !== local))
    return local.replace(/^(\d{2})(\d{4,5})(\d{4})$/, '($1) $2-$3')
  return phone || 'Sem identificação'
}
