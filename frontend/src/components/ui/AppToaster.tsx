import { Toaster, type ToasterProps } from 'sonner'

export function AppToaster({ theme }: { theme?: ToasterProps['theme'] }) {
  return (
    <Toaster
      theme={theme}
      position="bottom-right"
      gap={8}
      toastOptions={{
        classNames: {
          toast: '!rounded-[10px] !border !border-editor-border !bg-editor-surface !text-editor-text !shadow-[0_12px_32px_-14px_rgb(0_0_0/0.3)] !font-sans !text-[13px] !gap-2.5 !py-3 !px-3.5',
          description: '!text-editor-muted !text-xs',
          actionButton: '!bg-brand !text-brand-foreground !rounded-md !text-xs !font-medium',
          cancelButton: '!bg-editor-surface-2 !text-editor-text !rounded-md !text-xs',
          error: '[&_[data-icon]]:!text-error-red',
          warning: '[&_[data-icon]]:!text-warn',
        },
      }}
    />
  )
}
