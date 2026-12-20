import { useEffect, useRef } from 'react'
import { BookmarkPlus, Link2 } from 'lucide-react'
import { bookmarkletHref } from '@/lib/bookmarklet'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'

/**
 * 收藏夹导入书签：拖到浏览器书签栏，在商品页上点它（点这个按钮本身只提示怎么用）。
 * `primary` = 青柠主按钮 + 链接图标（设计稿 路由补充 14「商品图导入工具」）；默认是画布里用的虚线小按钮。
 * 拖进书签栏后，书签名就是按钮上的文字。
 */
export function BookmarkletButton({ className, variant = 'dashed', label = '导入到 Artoday' }: { className?: string; variant?: 'dashed' | 'primary'; label?: string }) {
  const ref = useRef<HTMLAnchorElement>(null)
  useEffect(() => {
    // React 19 会拦下 href 里的 javascript:，只能直接设置属性
    ref.current?.setAttribute('href', bookmarkletHref())
  }, [])
  const Icon = variant === 'primary' ? Link2 : BookmarkPlus
  return (
    <a
      ref={ref}
      draggable
      onClick={(e) => { e.preventDefault(); toast.message('把这个按钮拖到浏览器的书签栏，然后在商品页上点它') }}
      className={cn(
        'inline-flex h-[35px] cursor-grab items-center gap-2 rounded-md border px-[13px] text-xs font-[650] active:cursor-grabbing',
        variant === 'primary' ? 'border-lime bg-lime text-lime-ink hover:brightness-[0.97]' : 'border-dashed border-mark bg-lime/30 text-editor-text',
        className,
      )}
      title="拖到书签栏"
    >
      <Icon className="size-[15px]" />{label}
    </a>
  )
}
