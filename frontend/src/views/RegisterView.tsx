import { AccessPage } from '@/components/auth/AccessPage'

/** Standalone /register page with invitation code prefill from ?invite=. */
export default function RegisterView() {
  return <AccessPage mode="register" />
}
