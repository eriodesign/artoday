import { useEffect, useRef } from 'react'
import { BookmarkPlus, Link2 } from 'lucide-react'
import { bookmarkletHref } from '@/lib/bookmarklet'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'

/**
 * Drag the import bookmarklet to the bookmarks bar and run it on a product page. Clicking here shows
 * instructions. primary selects a lime link button. The default is a small dashed button. The label
 * becomes the bookmark title.
 */
export function BookmarkletButton({ className, variant = 'dashed', label = '导入到 Artoday' }: { className?: string; variant?: 'dashed' | 'primary'; label?: string }) {
  const ref = useRef<HTMLAnchorElement>(null)
  useEffect(() => {
    // React 19 filters javascript: URLs in href. Set the bookmarklet attribute directly.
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
