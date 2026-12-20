import * as React from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '@/lib/utils'

// Artoday buttons use a 35 px height, 5 px radius and 12 px text at weight 650.
// Use lime for primary actions, outline for paper buttons, black for dark fills and ghost or flat for borderless labels.
const buttonVariants = cva(
  'inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-md border text-xs font-[650] transition-colors disabled:pointer-events-none disabled:opacity-45 [&_svg]:pointer-events-none [&_svg]:size-[15px] [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'border-lime bg-lime text-lime-ink hover:brightness-[0.97]',
        pill: 'border-lime bg-lime text-lime-ink hover:brightness-[0.97]',
        black: 'border-onyx bg-onyx text-inverse hover:bg-onyx/90',
        outline: 'border-line bg-sheet text-editor-text hover:border-mark/60',
        secondary: 'border-line bg-panel text-editor-text hover:border-mark/60',
        destructive: 'border-line bg-sheet text-hot hover:border-hot/60',
        ghost: 'border-transparent bg-transparent text-mute hover:bg-panel hover:text-editor-text',
        flat: 'border-transparent bg-transparent text-editor-text hover:bg-panel',
        link: 'border-transparent px-0 text-editor-text underline decoration-line underline-offset-4 hover:decoration-editor-text',
        icon: 'size-8 border-transparent bg-transparent p-0 text-editor-text hover:bg-panel',
      },
      size: {
        default: 'h-[35px] px-[13px]',
        sm: 'h-7 px-2 text-[11px] [&_svg]:size-[14px]',
        xs: 'h-6 gap-1.5 rounded-sm px-1.5 text-[11px] [&_svg]:size-3',
        lg: 'h-11 px-4 text-sm',
        icon: 'size-8 p-0',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : 'button'
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      />
    )
  },
)
Button.displayName = 'Button'

export { Button, buttonVariants }
