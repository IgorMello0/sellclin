const base = import.meta.env.VITE_API_URL || (import.meta.env.PROD ? '/api' : 'http://localhost:4000/api')
const key = 'sellclin-platform-session'
export const platformSession = {
  get: () => sessionStorage.getItem(key),
  set: (token: string) => sessionStorage.setItem(key, token),
  clear: () => sessionStorage.removeItem(key),
}
export interface PlatformClinic {
  id: number; name: string; isActive: boolean;
  owner: { name: string; email: string; phone?: string | null } | null;
  platformProfile?: PlatformProfile | null;
  activation: 'active' | 'pending' | 'expired' | 'not_sent' | 'unverified';
  inviteExpiresAt: string | null;
  subscription: { planCode: string; billingCycle: string; accessSource: string; status: string; accessEndsAt: string | null; coveredBySharedPlan?: boolean } | null;
}
export interface PlatformProfile {
  contactName?: string | null; contactEmail?: string | null; contactPhone?: string | null;
  priceCents?: number | null; implementation?: string; notes?: string | null;
}
export interface PlatformDetails {
  company: { id: number; name: string; isActive: boolean; createdAt: string; owner: PlatformClinic['owner']; platformProfile: PlatformProfile | null;
    subscription: { planCode: string; billingCycle: string; accessSource: string; manualAccessEndsAt: string | null } | null };
  payments: Array<{ id: number; amountCents: number; paidAt: string; method: string; reference: string | null; notes: string | null; accessEndsAt: string; createdAt: string; actor: { name: string } }>;
  events: Array<{ id: number; kind: string; data: Record<string, any>; createdAt: string; actor: { name: string } }>;
  legacy: Array<{ id: number; action: string; timestamp: string; user: { name: string } }>;
  page: number; paymentsTotal: number; eventsTotal: number;
}
export interface ManualSubscription { planCode: string; billingCycle: string; accessEndsAt: string }
export interface ManualClinic extends ManualSubscription { companyName: string; ownerName: string; email: string; phone?: string }
export async function platformRequest<T>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') {
  const token = platformSession.get()
  const response = await fetch(`${base}/platform${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store',
  })
  const result = await response.json()
  if (!response.ok || !result.success) {
    if (response.status === 401 || response.status === 403) platformSession.clear()
    throw new Error(result.error?.message || 'Não foi possível concluir. Tente novamente.')
  }
  return result as { success: true; data: T; pagination?: { total: number; page: number; pageSize: number } }
}
export async function firstAccessRequest<T>(action: 'inspect' | 'activate', body: { token: string; password?: string }) {
  const response = await fetch(`${base}/first-access/${action}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store', referrerPolicy: 'no-referrer',
  })
  const result = await response.json()
  if (!response.ok || !result.success) throw new Error(result.error?.message || 'Não foi possível abrir o convite. Tente novamente.')
  return result.data as T
}
