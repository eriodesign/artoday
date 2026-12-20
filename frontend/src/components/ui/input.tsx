import * as React from 'react'
import { cn } from '@/lib/utils'

export type InputProps = React.InputHTMLAttributes<HTMLInputElement>

// Field with a panel background, thin border, 5 px radius and 13 px type at weight 500.
const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, type, ...props }, ref) => (
    <input
      type={type}
      ref={ref}
      className={cn(
        'flex h-[39px] w-full rounded-md border border-field-line bg-field px-2.5 text-[13px] font-medium text-editor-text transition-colors',
        'file:border-0 file:bg-transparent file:text-sm file:font-medium',
        'placeholder:font-normal placeholder:text-faint',
        'focus-visible:border-mark',
        'disabled:cursor-not-allowed disabled:opacity-50',
        className,
      )}
      {...props}
    />
  ),
)
Input.displayName = 'Input'

export { Input }
