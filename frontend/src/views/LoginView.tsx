import { AccessPage } from '@/components/auth/AccessPage'

/** Reuse the standalone /login component for login initiated from the home composer. */
export default function LoginView() {
  return <AccessPage mode="login" />
}
