import { lazy, Suspense } from 'react'
import { WorkingRim } from '@/components/ui/WorkingRim'
import { RouteLoading } from '@/components/ui/RouteLoading'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { BrowserRouter } from 'react-router-dom'
import { useAuthStore } from '@/stores/auth'
import App from './App'
import './styles/output.css'

const PublicReview = lazy(async () => ({ default: (await import('./PublicReview')).PublicReview }))

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: false,
    },
  },
})

useAuthStore.subscribe((state, prev) => {
  if (state.token !== prev.token || state.user?.id !== prev.user?.id) {
    queryClient.clear()
  }
})

export default function AppRoot() {
  // A transition keeps the old screen visible and hides the Suspense indicator on slow routes.
  return <BrowserRouter useTransitions={false}>
    <QueryClientProvider client={queryClient}>
      {location.pathname === '/review'
        ? <Suspense fallback={<RouteLoading />}><PublicReview /></Suspense>
        : <App />}
      <WorkingRim />
    </QueryClientProvider>
  </BrowserRouter>
}
