import { toast as sonner } from 'sonner'
import { copyCurrentPage, emitSuccessFeedback, type SuccessFeedback } from './successFeedback'

export const toast = Object.assign(
  (...args: Parameters<typeof sonner>) => sonner(...args),
  sonner,
  {
    success(...args: Parameters<typeof sonner.success>) {
      const id = sonner.success(...args)
      if (typeof args[0] === 'string') emitSuccessFeedback({ message: args[0] })
      return id
    },
  },
)

export function showPageSuccess(message: string, previous = copyCurrentPage(), origin?: SuccessFeedback['origin']) {
  if (previous) emitSuccessFeedback({ message, previous, origin })
  else sonner.success(message)
}
