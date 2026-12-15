import { createContext, useContext, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { empresasApi } from '@/lib/api'
import { useAuth } from './AuthContext'

const fallback = { individual: false, soleProvider: null as { id: number; name: string } | null }
const Mode = createContext(fallback)
export const useClinicMode = () => useContext(Mode)

export function ClinicModeProvider({ children }: { children: ReactNode }) {
  const { professional } = useAuth()
  const companyId = professional?.companyId
  const { data } = useQuery({
    queryKey: ['clinic-mode', companyId, professional?.id],
    enabled: !!companyId,
    queryFn: async () => {
      const result = await empresasApi.getMode()
      if (!result.success || result.data?.companyId !== Number(companyId)) throw new Error('Unidade indisponível')
      return result.data
    },
    refetchInterval: 60000,
    refetchOnWindowFocus: true,
  })
  return <Mode.Provider value={data ?? fallback}>{children}</Mode.Provider>
}
