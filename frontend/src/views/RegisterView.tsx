import { AccessPage } from '@/components/auth/AccessPage'

/** /register：独立注册页（设计稿 路由补充 02），`?invite=` 预填邀请码 */
export default function RegisterView() {
  return <AccessPage mode="register" />
}
