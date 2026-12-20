import { useId } from 'react'
import { Brush, Eraser, Image, Play, Scissors, Search, Sparkles } from 'lucide-react'
import { ToolIcon } from '@/components/ToolIcon'

// Keep the featured shortcuts recognizable even when the available tools change order.
export function MediaToolArt({ id }: { id: string }) {
  const uid = useId()
  const art = {
    cutout: <>
      <rect x="8" y="8" width="33" height="33" rx="7" fill="#e8ebf0" />
      <rect x="8" y="8" width="33" height="33" rx="7" fill={'url(#' + uid + ')'} />
      <rect x="14" y="13" width="23" height="23" rx="4" fill="#cbef49" stroke="#678120" strokeDasharray="3 2" />
      <Scissors x="28" y="21" width="23" height="23" color="#25301b" strokeWidth="2.2" />
    </>,
    white: <>
      <rect x="7" y="10" width="32" height="30" rx="6" fill="#9cafff" transform="rotate(-12 23 25)" />
      <rect x="16" y="9" width="32" height="31" rx="6" fill="#fff" stroke="#afbbec" />
      <Image x="21" y="13" width="22" height="22" color="#5c6ddb" />
    </>,
    color: <>
      {['#ff9678', '#ffcb61', '#34bfa4'].map((fill, i) => <rect key={fill} x="19" y="5" width="18" height="37" rx="5"
        fill={fill} stroke="white" strokeWidth="1.5" transform={'rotate(' + (i * 39 - 39) + ' 28 34)'} />)}
      <circle cx="28" cy="34" r="2.6" fill="white" />
    </>,
    upscale: <>
      <rect x="6" y="7" width="32" height="31" rx="7" fill="#d4ecf7" />
      <circle cx="29" cy="23" r="12" fill="#fff" />
      <Search x="12" y="5" width="40" height="40" color="#2f7ea3" strokeWidth="2.6" />
      <Sparkles x="21" y="15" width="16" height="16" fill="#9fd3ea" color="#2f7ea3" />
    </>,
    erase: <>
      <path d="M9 39h35" stroke="#eea7a3" strokeWidth="3" strokeLinecap="round" />
      <Eraser x="6" y="4" width="40" height="40" color="#ae4656" fill="#ffadac" strokeWidth="1.6" />
      <path d="M20 17l11 11 10-10-11-11z" fill="#ffe1d7" />
    </>,
    fill: <>
      <path d="M9 15h29M9 25h29M9 35h19" stroke="#ffc768" strokeWidth="9" strokeLinecap="round" />
      <Brush x="15" y="3" width="37" height="37" color="#613d19" fill="#fff6dd" strokeWidth="1.8" />
    </>,
    translate: <>
      <rect x="5" y="6" width="29" height="28" rx="7" fill="#2777ca" />
      <rect x="23" y="16" width="28" height="27" rx="6" fill="#dcf2ff" stroke="white" strokeWidth="1.5" />
      <text x="10" y="25" fontSize="16" fontWeight="600" fill="#fff">文</text>
      <text x="31" y="36" fontSize="18" fontWeight="700" fill="#2069bd">A</text>
    </>,
    video_upscale: <>
      <rect x="7" y="12" width="39" height="29" rx="7" fill="#313948" />
      <Play x="18" y="18" width="17" height="17" color="#d2f853" fill="#d2f853" />
      <Sparkles x="31" y="3" width="21" height="21" fill="#99e0c8" color="#30a78a" />
    </>,
  }[id]
  if (!art) return <ToolIcon id={id} />
  return <svg aria-hidden width="52" height="46" viewBox="0 0 56 48">
    {id === 'cutout' && <defs>
      <pattern id={uid} width="10" height="10" patternUnits="userSpaceOnUse">
        <path d="M0 0h5v5H0zM5 5h5v5H5z" fill="#c7cdd5" />
      </pattern>
    </defs>}
    {art}
  </svg>
}
