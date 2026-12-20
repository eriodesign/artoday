import { BotAvatar, type BotAvatarProps, type BotAvatarState, type BotAvatarType } from 'bot-avatars'
import { useBotStore, type BotShading } from '@/stores/bot'
import { useThemeStore } from '@/stores/theme'
import { useWorkspacePrefs } from '@/stores/workspacePrefs'
import { useTasksStore } from '@/stores/tasks'
import { useWorkflowRunStore } from '@/stores/workflowRun'
import { useStudioActivity } from '@/stores/studioActivity'

export function useGlobalBotStatus() {
  const activeTasks = useTasksStore((s) => s.active)
  const workflowRunning = useWorkflowRunStore((s) => s.isRunning())
  const studioBusy = useStudioActivity((s) => s.busy)
  const busy = activeTasks > 0 || workflowRunning || studioBusy
  return { busy, activeTasks }
}

export interface ArtodayBotProps extends Omit<BotAvatarProps, 'type' | 'state' | 'shading' | 'theme'> {
  type?: BotAvatarType
  state?: BotAvatarState
  shading?: BotShading
  size?: number
}

/** Keep the avatar's extra room for jumps when downsampling its canvas. */
export function ArtodayBot({ type, state = 'default', shading, size = 40, paused, ...rest }: ArtodayBotProps) {
  const savedType = useBotStore((s) => s.type)
  const savedShading = useBotStore((s) => s.shading)
  const theme = useThemeStore((s) => s.resolved)
  const reduced = useWorkspacePrefs((s) => s.general.reducedMotion)
  // BotAvatar sizes its fur texture and canvas from the layout size, before DPR.
  const renderSize = Math.max(size, size >= 48 ? 144 : 80)
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center overflow-visible align-middle leading-none"
      style={{ width: size, height: size }}
      data-dw-skip
    >
      <span className="inline-flex shrink-0" style={{ transform: `scale(${size / renderSize})` }}>
        <BotAvatar
          type={type ?? savedType}
          state={state}
          shading={shading ?? savedShading}
          size={renderSize}
          theme={theme}
          paused={reduced || paused}
          face="mouth"
          furLength={1.65}
          furFuzz={0.98}
          furClumps={0.54}
          shine={0.5}
          sheen={0.4}
          lightFront={36}
          turn={0.65}
          jumpHeight={18}
          jumpEvery={14}
          {...rest}
        />
      </span>
    </span>
  )
}
