import { Check } from 'lucide-react'
import { ArtodayBot } from '@/components/ui/ArtodayBot'
import { cn } from '@/lib/utils'
import { BOT_CHOICES, useBotStore } from '@/stores/bot'

const materials = [
  { shading: 'fabric', label: '毛绒' },
  { shading: 'plastic', label: '光泽' },
] as const

export function BotAppearance() {
  const type = useBotStore((s) => s.type)
  const shading = useBotStore((s) => s.shading)
  const setType = useBotStore((s) => s.setType)
  const setShading = useBotStore((s) => s.setShading)

  return (
    <section className="sheet">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2>切换形象</h2>
        <div role="group" aria-label="形象材质" className="inline-flex rounded-full bg-panel p-0.5 text-xs">
          {materials.map((item) => (
            <button
              key={item.shading}
              type="button"
              aria-pressed={shading === item.shading}
              onClick={() => setShading(item.shading)}
              className={cn(
                'rounded-full px-3! py-1.5! text-xs! transition-colors',
                shading === item.shading ? 'bg-sheet! font-semibold! text-editor-text shadow-2xs' : 'text-mute! hover:text-editor-text!',
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
      <div className="[display:grid] grid-cols-2 gap-2 sm:grid-cols-4">
        {BOT_CHOICES.map((item) => {
          const selected = type === item.type
          return (
            <button
              key={item.type}
              type="button"
              aria-pressed={selected}
              onClick={() => setType(item.type)}
              className={cn(
                'group/bot-choice relative flex min-w-0 flex-col items-center gap-1! rounded-xl border! px-2! py-3! text-xs! whitespace-normal! transition-colors',
                selected
                  ? 'border-mark/65! bg-lime/20! font-semibold! text-editor-text!'
                  : 'border-transparent! bg-panel/50! text-mute! hover:border-line! hover:bg-panel! hover:text-editor-text!',
              )}
            >
              <span aria-hidden className="pointer-events-none flex motion-safe:transition-transform motion-safe:group-hover/bot-choice:scale-110">
                <ArtodayBot type={item.type} size={52} paused interactive={false} jumpEvery={0} />
              </span>
              <span className="max-w-full break-words">{item.label}</span>
              {selected && <Check aria-hidden className="absolute right-2 top-2 size-4 text-mark" />}
            </button>
          )
        })}
      </div>
    </section>
  )
}
