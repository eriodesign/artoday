import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

/**
 * `cn` — merge classNames intelligently. Used by every shadcn component to
 * combine prop-supplied className with built-in Tailwind tokens; without
 * tailwind-merge, repeated atoms like `text-xs text-sm` don't deconflict.
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}
