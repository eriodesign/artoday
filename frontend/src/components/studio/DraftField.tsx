import { DraftInput as Input, DraftTextarea as Textarea } from '@/components/ui/DraftField'
import type { ComponentProps } from 'react'

export function DraftInput(props: ComponentProps<typeof Input>) {
  return <Input delay={400} {...props} />
}

export function DraftTextarea(props: ComponentProps<typeof Textarea>) {
  return <Textarea delay={400} {...props} />
}
