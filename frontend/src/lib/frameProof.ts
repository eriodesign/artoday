import type { FrameElement } from '@/types/board'

type Version = NonNullable<FrameElement['reviews']>[number]

function escapeText(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

export function proofPage(title: string, index: number, version: Pick<Version, 'created' | 'notes' | 'approved'>, png: string) {
  if (!/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(png)) throw new Error('快照格式无效')
  const label = escapeText(title || '画板') + ' · v' + (index + 1)
  const pct = (n: number) => Math.round(Math.max(0, Math.min(1, Number(n) || 0)) * 10000) / 100 + '%'
  const markers = version.notes.map(({ x, y }, i) =>
    '<a aria-label="批注 ' + (i + 1) + '" href="#n' + i + '" style="left:' + pct(x) + ';top:' + pct(y) + '">' + (i + 1) + '</a>').join('')
  const notes = version.notes.map(({ text }, i) => '<li id="n' + i + '">' + escapeText(text) + '</li>').join('')
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:"><title>' + label + '</title>' +
    '<style>body{margin:4vw auto;padding:0 5vw;max-width:1280px;background:#f6f7f3;color:#20251c;font:16px/1.65 system-ui;overflow-wrap:anywhere}header{font-size:13px}h1{font-size:clamp(24px,4vw,42px);letter-spacing:-.04em}main{display:grid;grid-template-columns:minmax(0,1fr) 300px;gap:32px;align-items:start}figure{position:relative;margin:0;background:white}img{display:block;width:100%}a{position:absolute;transform:translate(-50%,-50%);background:#203520;color:#dbff77;border:2px solid white;border-radius:50%;text-align:center;min-width:26px;text-decoration:none}ol{margin:0;padding-left:26px}li{border-bottom:1px solid #ddd;padding:10px;white-space:pre-wrap}li:target{background:#dbff77}@media(max-width:800px){main{grid-template-columns:1fr}}</style>' +
    '<header>Creator　/　只读评审　·　' + (version.approved ? '已定稿' : '待评审') + '　·　' + new Date(version.created).toLocaleString('zh-CN') + '</header><h1>' + label +
    '</h1><main><figure><img alt="画板快照" src="' + png + '">' + markers + '</figure><section><b>批注 · ' + version.notes.length + '</b><ol>' + notes + '</ol></section></main></html>'
}

export async function downloadProof(title: string, index: number, version: Version) {
  const url = new URL(version.url, location.href)
  if (url.origin !== location.origin || !url.pathname.startsWith('/storage/')) throw new Error('仅可导出本站快照')
  const res = await fetch(url, { redirect: 'error' })
  if (!res.ok) throw new Error('原快照已失效')
  const blob = await res.blob()
  const png = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('无法读取快照'))
    reader.readAsDataURL(blob)
  })
  const file = new Blob([proofPage(title, index, version, png)], { type: 'text/html;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(file)
  a.download = 'review-v' + (index + 1) + '.html'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1500)
}
