import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft, Lock } from 'lucide-react'
import { useConfirm } from '@/components/ui/confirm'
import { useEngineStore } from '@/stores/engine'
import http from '@/lib/http'
import { toast } from '@/lib/toast'
import { Setting } from './Preferences'

type KeyStatus = { configured: boolean; version: string; environment: boolean }
const path = '/admin/engine-key'

export function PlatformEngine({ children, onChange }: { children: ReactNode; onChange: () => void }) {
  const [status, setStatus] = useState<KeyStatus>()
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [ask, dialog] = useConfirm()
  useEffect(() => {
    http
      .get<KeyStatus, KeyStatus>(path)
      .then(setStatus)
      .catch(() => toast.error('无法读取平台引擎状态'))
  }, [])
  const update = async (remove: boolean) => {
    if (
      !status ||
      busy ||
      !(await ask({
        title: remove ? '移除平台密钥？' : status.configured ? '替换平台密钥？' : '启用平台密钥？',
        description: remove
          ? (status.environment ? '移除后全站将使用服务器配置的平台密钥。' : '移除后全站将暂停模型调用，用户积分保持不变。')
          : '新密钥将用于全站模型调用和报价。用户仍使用各自的积分余额。',
        confirm: remove ? '确认移除' : '确认启用',
      }))
    )
      return
    setBusy(true)
    try {
      const result = await http.request<KeyStatus, KeyStatus>({
        url: path,
        method: remove ? 'delete' : 'put',
        headers: { 'If-Match': status.version },
        data: remove ? undefined : { api_key: key.trim() },
      })
      setKey('')
      setStatus(result)
      onChange()
      toast.success(remove ? '平台密钥已移除' : '平台密钥已保存')
      void useEngineStore.getState().load(true)
    } catch (e) {
      toast.error(
        (e as Error).message === 'credential_changed'
          ? '密钥已更改，请刷新后重试'
          : '未能更改平台密钥，请核对输入和连接',
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <div className="between">
        <div>
          <h1>上游引擎</h1>
          <small>统一调用模型，用户购买积分后按实际用量结算。</small>
        </div>
        <Link className="action" to="/bm/models">
          <ArrowLeft size={16} />
          查看模型价格
        </Link>
      </div>
      {children}
      <div className="settingsbody">
        <div className="sheet">
          <h2>平台密钥</h2>
          <Setting label="平台 API 密钥" sub="仅平台管理员可变更。生效后用于所有用户的模型调用。">
            <span className="tag">
              {!status ? '读取中' : status.configured ? '已配置' : status.environment ? '服务器环境配置' : '未配置'}
            </span>
          </Setting>
          <div className="col">
            <label className="field">
              新密钥
              <input
                type="password"
                autoComplete="off"
                placeholder="粘贴新的 API 密钥"
                value={key}
                onChange={(e) => setKey(e.target.value)}
              />
            </label>
            <small>保存前自动校验服务授权。密钥加密保存，无法查看原文。</small>
            <div className="row">
              <button
                className="action primary"
                disabled={!status || busy || key.trim().length < 8}
                onClick={() => update(false)}
              >
                <Lock size={16} />
                保存并启用
              </button>
              <button className="action" disabled={busy || !status?.configured} onClick={() => update(true)}>
                移除平台密钥
              </button>
            </div>
          </div>
        </div>
      </div>
      {dialog}
    </>
  )
}
