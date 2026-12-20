import { AccessPage } from '@/components/auth/AccessPage'

/** /login：独立登录页（设计稿 路由补充 01）。首页按「开始」时的登录页复用此组件（设计稿 18） */
export default function LoginView() {
  return <AccessPage mode="login" />
}
