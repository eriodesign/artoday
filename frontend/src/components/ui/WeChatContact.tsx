import { useEffect, useRef, useState } from 'react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useT } from '@/stores/locale'
import { cn } from '@/lib/utils'

interface WeChatContactProps {
  variant?: 'guest' | 'header'
  className?: string
}

function WeChatIcon({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={cn('shrink-0', className)}
    >
      <path
        d="M9.5 4C5.36 4 2 6.84 2 10.35c0 2.02 1.11 3.82 2.85 4.99l-.72 2.18 2.52-1.26c.9.26 1.86.4 2.85.4.29 0 .58-.01.86-.04A6.1 6.1 0 0 1 9.9 14.3c0-3.36 3.16-6.09 7.06-6.09.25 0 .49.01.73.04C16.88 5.77 13.52 4 9.5 4Z"
        fill="#07C160"
      />
      <circle cx="7.1" cy="8.9" r="1" fill="#fff" />
      <circle cx="11.8" cy="8.9" r="1" fill="#fff" />
      <path
        d="M22 14.3c0-2.97-2.8-5.38-6.25-5.38-3.45 0-6.25 2.41-6.25 5.38 0 2.97 2.8 5.38 6.25 5.38.74 0 1.46-.11 2.12-.32l1.94.97-.55-1.67C20.9 17.64 22 16.08 22 14.3Z"
        fill="#07C160"
        fillOpacity="0.92"
      />
      <circle cx="13.8" cy="13.4" r="0.85" fill="#fff" />
      <circle cx="17.7" cy="13.4" r="0.85" fill="#fff" />
    </svg>
  )
}

/** QR code image of the support WeChat account (VITE_WECHAT_CONTACT_IMAGE); the entry is hidden without it. */
const QR_IMAGE = String(import.meta.env.VITE_WECHAT_CONTACT_IMAGE || '')

export function WeChatContact(props: WeChatContactProps) {
  return QR_IMAGE ? <WeChatContactPopover {...props} /> : null
}

/**
 * The contact popover stays open as the pointer enters it. Support click toggling and Escape for touch
 * and keyboard users.
 */
function WeChatContactPopover({ variant = 'header', className }: WeChatContactProps) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const closeTimer = useRef<number | undefined>(undefined)
  const hoveredAt = useRef(0)

  const clearTimer = () => {
    if (closeTimer.current !== undefined) {
      window.clearTimeout(closeTimer.current)
      closeTimer.current = undefined
    }
  }
  const openByHover = () => {
    clearTimer()
    setOpen((prev) => {
      if (!prev) hoveredAt.current = Date.now()
      return true
    })
  }
  const scheduleClose = () => {
    clearTimer()
    closeTimer.current = window.setTimeout(() => {
      setOpen(false)
      closeTimer.current = undefined
    }, 160)
  }

  useEffect(() => clearTimer, [])

  const triggerClass = variant === 'guest' ? 'wechat-guest' : 'run-history'

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        clearTimer()
        setOpen(next)
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(triggerClass, className)}
          aria-label={t('微信联系')}
          title={t('微信联系')}
          onClick={(e) => {
            if (open && Date.now() - hoveredAt.current < 350) e.preventDefault()
          }}
          onPointerEnter={(e) => {
            if (e.pointerType !== 'touch') openByHover()
          }}
          onPointerLeave={(e) => {
            if (e.pointerType !== 'touch') scheduleClose()
          }}
        >
          <WeChatIcon size={variant === 'guest' ? 16 : 15} />
          <span>{t('微信联系')}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        collisionPadding={12}
        className="w-[248px] max-w-[calc(100vw-24px)] rounded-2xl p-3.5 shadow-lg"
        onPointerEnter={(e) => {
          if (e.pointerType !== 'touch') openByHover()
        }}
        onPointerLeave={(e) => {
          if (e.pointerType !== 'touch') scheduleClose()
        }}
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        <div className="mb-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[13px] font-semibold text-editor-text">
            <WeChatIcon size={16} />
            <span>{t('微信联系')}</span>
          </div>
          <span className="rounded-full bg-[#07C160]/12 px-2 py-0.5 text-[11px] font-medium text-[#07C160]">
            {t('积分充值 · 咨询')}
          </span>
        </div>
        <div className="overflow-hidden rounded-xl bg-white p-1.5 ring-1 ring-black/8">
          <img
            src={QR_IMAGE}
            alt={t('微信联系二维码')}
            loading="lazy"
            decoding="async"
            draggable={false}
            className="block aspect-[806/1024] w-full rounded-lg object-contain"
          />
        </div>
        <p className="mt-2.5 text-center text-[11.5px] leading-relaxed text-mute">
          {t('扫码加微信，支持积分充值与人工协助')}
        </p>
      </PopoverContent>
    </Popover>
  )
}
