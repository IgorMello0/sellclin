import { type ReactNode } from 'react'
import { ChevronDown, ChevronRight, CircleHelp, Inbox, Loader2, type LucideIcon } from 'lucide-react'
import { Button } from './button'
import { Switch } from './switch'
import { AlertDialog, AlertDialogContent, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from './alert-dialog'

export function PageTitle({children, compact = false}: {children:ReactNode; compact?:boolean}) {
  return <h1 className={'font-headline font-bold tracking-tight text-primary ' + (compact ? 'text-lg' : 'text-2xl sm:text-3xl')}>{children}</h1>
}

export function StatusPill({children, tone = 'neutral'}:{children:ReactNode; tone?:'success'|'warning'|'error'|'neutral'}) {
  const colors = {success:'bg-emerald-50 text-emerald-800', warning:'bg-amber-50 text-amber-900', error:'bg-red-50 text-red-800', neutral:'bg-slate-100 text-slate-600'}
  return <span role="status" className={'inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold '+colors[tone]}>
    <span className="size-2 shrink-0 rounded-full bg-current"/>{children}</span>
}

const line = 'flex w-full min-w-0 min-h-14 items-center gap-3 rounded-xl px-2 py-3 text-left text-sm font-semibold text-primary sm:px-4 sm:py-4 sm:text-base'
type Row = {icon:LucideIcon; label:string; disabled?:boolean}
export function ActionRow({icon:Icon,label,disabled,onClick,highlight=false}:Row & {onClick:()=>void;highlight?:boolean}) {
  return <button type="button" disabled={disabled} onClick={onClick} className={line+' disabled:opacity-60 '+(highlight?'bg-blue-50 hover:bg-blue-100':'hover:bg-slate-50')}>
    <Icon aria-hidden className="size-5 shrink-0"/>{label}<ChevronRight aria-hidden className="ml-auto size-5 shrink-0"/></button>
}
export function ToggleRow({icon:Icon,label,disabled,checked,onChange,children}:Row & {checked:boolean;onChange:(v:boolean)=>void;children?:ReactNode}) {
  return <div className={line}><Icon aria-hidden className="size-5 shrink-0"/>
    <div className="min-w-0 flex-1">{label}<div className="mt-1 text-sm font-normal text-muted-foreground">{children}</div></div>
    <Switch aria-label={label} disabled={disabled} checked={checked} onCheckedChange={onChange}/></div>
}
export function Disclosure({icon:Icon = CircleHelp,label,children}:{icon?:LucideIcon;label:string;children:ReactNode}) {
  return <details className="group/disclosure min-w-0 border-t">
    <summary className={line+' cursor-pointer list-none hover:bg-slate-50 [&::-webkit-details-marker]:hidden'}>
      <Icon aria-hidden className="size-5 shrink-0"/>{label}<ChevronDown aria-hidden className="ml-auto size-5 shrink-0 group-open/disclosure:rotate-180"/>
    </summary><div className="space-y-4 px-2 pb-5 text-sm sm:px-4">{children}</div>
  </details>
}
export function ActionBar({children}:{children:ReactNode}) {
  return <div className="flex flex-wrap items-center justify-end gap-3 border-t pt-4 [&_button]:min-h-11 max-sm:[&_button]:w-full">{children}</div>
}
export function PanelState({children,loading=false,retry}:{children:ReactNode;loading?:boolean;retry?:()=>void}) {
  const Icon = loading ? Loader2 : Inbox
  return <div role={retry?'alert':'status'} className="grid justify-items-center gap-3 p-6 text-center text-sm text-muted-foreground">
    <Icon aria-hidden className={loading?'animate-spin':''}/>{children}{retry && <Button variant="outline" onClick={retry}>Tentar novamente</Button>}</div>
}
export function ConfirmAction({open,onOpenChange,title,children,onConfirm}:{open:boolean;onOpenChange:(v:boolean)=>void;title:string;children:ReactNode;onConfirm:()=>void}) {
  return <AlertDialog open={open} onOpenChange={onOpenChange}><AlertDialogContent>
    <AlertDialogTitle>{title}</AlertDialogTitle><AlertDialogDescription>{children}</AlertDialogDescription>
    <AlertDialogFooter><AlertDialogCancel onClick={()=>onOpenChange(false)}>Cancelar</AlertDialogCancel><AlertDialogAction onClick={()=>{onOpenChange(false);onConfirm()}}>Confirmar</AlertDialogAction></AlertDialogFooter>
  </AlertDialogContent></AlertDialog>
}
