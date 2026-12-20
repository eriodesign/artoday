import test from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createTestServer } from './testServer.mjs'

const server = await createTestServer()
const { GenerationFailure, generationFailure } = await server.ssrLoadModule('/src/components/studio/GenerationFailure.tsx')
const render = (message, code, compact) => renderToStaticMarkup(createElement(GenerationFailure, { message, code, compact }))

test('cards use public codes even when a generic message was saved', () => {
  for (const [code, reason, action] of [
    ['content_policy_violation', /内容审核未通过.*UNSAFE/, /修改后再提交/],
    ['model_maintenance', /模型维护中/, /其他模型/],
    ['ai_image_service_unavailable', /上游服务暂不可用.*HTTP 503/, /切换模型/],
    ['ai_provider_rate_limited', /上游请求限流/, /稍后再试/],
    ['ai_provider_error', /上游请求异常/, /未返回具体原因/],
    ['upstream_timeout', /等待模型响应超时/, /避免重复提交/],
    ['ai_image_no_output', /模型未返回图片/, /切换模型/],
  ]) {
    const html = render('private diagnostic', code)
    assert.match(html, reason)
    assert.match(html, action)
    assert.doesNotMatch(html, /private diagnostic/)
    assert.match(render('', code, true), reason)
  }
})

test('saved messages and live failures agree, with no invented causes', () => {
  for (const msg of ['UNSAFE', '{"error":{"code":"image_unsafe"}}', 'Your request did not pass content safety review.', '原图或提示词未通过内容审核，请检查素材和描述后再提交']) {
    assert.match(render(msg), /UNSAFE/)
  }
  assert.match(render('该模型正在维护，请换用其他模型或稍后再试'), /模型维护中/)
  assert.match(render('生图服务暂时不可用（503），请稍后再试'), /HTTP 503/)
  assert.match(render('模型服务暂时不可用（模型执行失败，请检查输入或稍后重试。）'), /未返回具体原因/)
  for (const msg of ['unsafe_detector_timeout', 'safety service unavailable', '该模型仅支持自动尺寸', '请上传视频']) {
    assert.equal(generationFailure(msg), undefined)
    assert.equal(render(msg), msg)
  }
})
