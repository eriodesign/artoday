import { cleanError, contentRejected } from '@/lib/brand'

type Failure = { title: string; tag?: string; advice: string }

// Only show public categories. Older canvases have the message but no code.
export function generationFailure(message = '', code?: string): Failure | undefined {
  if (code === 'content_policy_violation' || contentRejected(message)) {
    return { title: '内容审核未通过', tag: 'UNSAFE', advice: '请检查提示词和参考素材，修改后再提交。' }
  }
  if (code === 'model_maintenance' || /\bmodel_maintenance\b|模型正在维护|模型维护中|model is under maintenance/i.test(message)) {
    return { title: '模型维护中', advice: '请选择其他模型，或等维护结束后再试。' }
  }
  if (code === 'ai_image_service_unavailable' || /ai_image_service_unavailable|服务暂时不可用（503）|HTTP\s*503\b/i.test(message)) {
    return { title: '上游服务暂不可用', tag: 'HTTP 503', advice: '请稍后重试，或切换模型。' }
  }
  if (code === 'ai_provider_rate_limited' || /上游请求过多|ai_provider_rate_limited/.test(message)) {
    return { title: '上游请求限流', advice: '请求过于频繁，请稍后再试' }
  }
  if (code === 'upstream_timeout' || /模型生成超时|网关等待响应超时|upstream_timeout/.test(message)) {
    return { title: '等待模型响应超时', advice: '请先查看生成记录，避免重复提交。' }
  }
  if (code === 'ai_image_no_output' || /模型没有返回图片|ai_image_no_output/.test(message)) {
    return { title: '模型未返回图片', advice: '请稍后重试，或切换模型。' }
  }
  if (code === 'ai_provider_error' || /上游请求异常，未返回具体原因|模型执行失败，请检查输入或稍后重试/.test(message)) {
    return { title: '上游请求异常', advice: '未返回具体原因，请稍后重试或更换模型。' }
  }
}

export function GenerationFailure({ message, code, compact = false }: { message?: string; code?: string; compact?: boolean }) {
  const failure = generationFailure(message, code)
  if (!failure) return <>{cleanError(message) || '生成失败'}</>
  return (
    <span className="[overflow-wrap:anywhere]">
      <span className="font-[650]">{failure.title}</span>
      {failure.tag && <span dir="ltr" className="ml-1.5 inline-block rounded border border-current/25 px-1 align-middle font-mono text-[10px] leading-4">{failure.tag}</span>}
      {!compact && <span className="mt-0.5 block font-normal text-editor-text">{failure.advice}</span>}
    </span>
  )
}
