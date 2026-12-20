import { useRef, useState } from 'react'
import { FolderOpen, ImagePlus, Share2 } from 'lucide-react'
import { uploadToLibrary } from '@/api/library'
import { teamWrite, useTeam, useTeamAction, type TeamAsset } from '@/api/work'
import { TeamLibrary } from '@/components/library/LibraryBrowser'
import { Modal } from './common'

export function TeamUpload({ work }: { work?: string }) {
  const { team, workspace } = useTeam()
  const { perform, busy } = useTeamAction()
  const input = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File>()
  const [category, setCategory] = useState('')
  if (!team || workspace.role === 'viewer') return null
  return <>
    <button type="button" className={work ? 'tw-btn' : 'action primary'} onClick={() => input.current?.click()}>
      <ImagePlus size={16} />上传素材
    </button>
    <input ref={input} hidden type="file" accept="image/*,video/mp4" onChange={e => {
      setFile(e.target.files?.[0])
      setCategory('')
      e.target.value = ''
    }} />
    {file && <Modal title="确认共享" close={() => setFile(undefined)}>
      <form className="tw-form" onSubmit={e => {
        e.preventDefault()
        void perform(async () => {
          const asset = await uploadToLibrary(file, file.name)
          await teamWrite('/team/assets', { url: asset.url, label: file.name, category, work_id: work })
        }, () => setFile(undefined))
      }}>
        <b data-i18n-skip>{file.name}</b><p>此素材将对团队成员可见，可在其他工作中使用。</p>
        <label>分类<input maxLength={48} value={category} onChange={e => setCategory(e.target.value)} /></label>
        <button className="tw-btn tw-primary" disabled={busy}>确认共享</button>
      </form>
    </Modal>}
  </>
}

export function TeamFiles({ work, editable }: { work: string; editable?: boolean }) {
  const { busy, perform } = useTeamAction()
  const [publish, ask] = useState<TeamAsset>()
  return <div className="tw tw-stack">
    <div className="tw-between tw-wrap">
      <h2><FolderOpen size={16} />工作素材</h2>
      {editable && <TeamUpload work={work} />}
    </div>
    <div className="lib-list"><TeamLibrary work={work} actions={editable ? file =>
      <button type="button" title="共享到团队素材库" aria-label="共享到团队素材库" onClick={() => ask(file)}><Share2 size={14} /></button>
      : undefined} /></div>
    {publish && <Modal title="共享到团队素材库" close={() => ask(undefined)}>
      <p>此素材将对团队成员可见，可在其他工作中使用。</p>
      <div className="tw-actions"><button disabled={busy} className="tw-btn tw-primary" onClick={() => perform(() =>
        teamWrite('/team/assets', { url: publish.url, label: publish.label }), () => ask(undefined))}>确认共享</button></div>
    </Modal>}
  </div>
}
