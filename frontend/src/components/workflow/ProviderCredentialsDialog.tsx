import { useState, type ReactNode } from 'react'
import { EngineSettingsDialog } from '@/components/studio/EngineSettingsDialog'

export function ProviderCredentialsDialog({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <EngineSettingsDialog open={open} onOpenChange={setOpen}>
      {children}
    </EngineSettingsDialog>
  )
}
