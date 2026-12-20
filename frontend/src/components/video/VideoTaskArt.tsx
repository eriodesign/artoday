import { templateCovers } from './videoTaskCovers'

export { templateCovers }

function Still() {
  return <>
    <rect className="vt-paper" x="46" y="28" width="128" height="80" rx="9" fill="#fff" transform="rotate(8 110 68)" />
    <g className="vt-paper vt-photo">
      <rect x="46" y="23" width="128" height="80" rx="9" fill="white" />
      <image x="50" y="27" width="120" height="72" href="/market/text_to_image-cover-sm.webp" preserveAspectRatio="xMidYMid slice" style={{ clipPath: 'inset(0 round 6px)' }} />
    </g>
    <circle cx="110" cy="63" r="17" fill="#2e250f" fillOpacity=".24" stroke="#fff" strokeOpacity=".85" />
    <path d="M106 57Q106 55.5 107.5 56.4L117 62Q118.5 63 117 64L107.5 69.6Q106 70.5 106 69Z" fill="#fff" />
    <path fill="#a9c334" stroke="#fff" strokeWidth="1.4" d="M177 10Q178 25 193 26Q178 27 177 42Q176 27 161 26Q176 25 177 10Z M29 79Q30 87 38 88Q30 89 29 97Q28 89 20 88Q28 87 29 79Z" />
  </>
}

const levels = [4, 6, 9, 6, 4, 8, 10, 4, 6, 4, 9, 7, 5, 2, 5, 6, 8, 4, 2, 5, 7, 4]
function Timeline() {
  return <g transform="rotate(-5 110 65)">
    <g className="vt-paper">
      <rect x="33" y="28" width="154" height="74" rx="10" fill="#fff" />
      <path stroke="#8fb1bf" strokeWidth="4" strokeDasharray="1 5" d="M43 39h134" />
      <image href="/market/garment_visual-cover-sm.webp" x="42" y="46" width="47" height="27" preserveAspectRatio="xMidYMid slice" />
      <image href={templateCovers.lookbook} x="92" y="46" width="36" height="27" preserveAspectRatio="xMidYMid slice" />
      <image href="/market/panorama-example-sm.webp" x="131" y="46" width="47" height="27" preserveAspectRatio="xMidYMid slice" />
      <rect x="42" y="76" width="136" height="16" rx="3" fill="#d2e6ee" />
      <path d={Array.from({ length: 44 }, (_, i) => {
        const h = levels[i % levels.length]
        return 'M' + (45 + i * 3) + ' ' + (84 - h / 2) + 'v' + h
      }).join('')} stroke="#3d8aa8" strokeWidth="1.8" strokeLinecap="round" />
    </g>
    <path className="vt-playhead" fill="#226f8c" d="M84 21h12v10l-5 4v73h-2V35l-5-4Z" />
    <path className="vt-cursor" d="M132 77l25 11-10 3 7 9-5 3-7-9-5 9Z" fill="#1a4e63" stroke="white" strokeWidth="2" strokeLinejoin="round" />
  </g>
}

function Slate() {
  return <>
    <g className="vt-paper" transform="rotate(12 148 63)">
      <rect x="111" y="23" width="78" height="80" rx="7" fill="white" />
      <image href={templateCovers.drama} x="117" y="29" width="66" height="46" preserveAspectRatio="xMidYMid slice" />
      <path stroke="#e5cbbd" strokeWidth="3" strokeLinecap="round" d="M124 83h56m-56 8h46" />
    </g>
    <g className="vt-paper" transform="rotate(-8 89 79)">
      <rect x="39" y="52" width="100" height="59" rx="7" fill="#333439" />
      <rect x="39" y="52" width="100" height="14" rx="2" fill="#22232a" />
      <path fill="#fffcf4" d="M60 52h13L62 66H49Zm26 0h13L88 66H75Zm26 0h13l-11 14h-13Z" />
      <g className="vt-snap">
        <rect x="39" y="36" width="100" height="14" rx="2" fill="#22232a" />
        <path fill="#fffcf4" d="M49 36h13l11 14H60Zm26 0h13l11 14H86Zm26 0h13l11 14h-13Z" />
      </g>
      <path d="M39 43h6l10 15v8H39Z" fill="#44454c" />
      <circle cx="44" cy="49" r="1.8" fill="#dadadd" /><circle cx="49" cy="61" r="1.8" fill="#dadadd" />
      <path stroke="#e4ded8" strokeOpacity=".8" d="M49 76h80M49 96h80M76 76v20m26 0V76" />
    </g>
  </>
}

function ViralClone() {
  return <>
    <g className="vt-paper" transform="rotate(-7 74 68)">
      <rect x="38" y="18" width="66" height="96" rx="11" fill="#18181b" />
      <image href={templateCovers.ugc} x="43" y="23" width="56" height="86" preserveAspectRatio="xMidYMid slice" style={{ clipPath: 'inset(0 round 8px)' }} />
      <circle cx="71" cy="66" r="13" fill="#000" fillOpacity=".36" stroke="#fff" strokeOpacity=".9" />
      <path d="M68 61.5L76 66L68 70.5Z" fill="#fff" />
    </g>
    <path d="M104 64C112 58 118 58 126 64" stroke="#a9c334" strokeWidth="2.4" strokeLinecap="round" strokeDasharray="3 3" />
    <path d="M123 60L128 64.5L122 68" stroke="#a9c334" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    <g className="vt-paper" transform="rotate(6 154 64)">
      <rect x="122" y="16" width="66" height="96" rx="11" fill="#fff" />
      <image href="/market/product_main-example-sm.webp" x="127" y="21" width="56" height="86" preserveAspectRatio="xMidYMid slice" style={{ clipPath: 'inset(0 round 8px)' }} />
      <rect x="132" y="88" width="46" height="14" rx="7" fill="#d3f346" />
      <path d="M144 95h22" stroke="#1d1e19" strokeWidth="2.2" strokeLinecap="round" />
    </g>
    <path fill="#a9c334" stroke="#fff" strokeWidth="1.4" d="M188 12Q189 23 200 24Q189 25 188 36Q187 25 176 24Q187 23 188 12Z" />
  </>
}

const illustrations = { generate: Still, edit: Timeline, studio: Slate, viral: ViralClone }

export const entryArt: Partial<Record<string, keyof typeof illustrations>> = {
  viral_clone: 'viral', episode: 'studio', media: 'edit', home: 'generate',
}

export function VideoTaskArt({ task }: { task: keyof typeof illustrations }) {
  const Illustration = illustrations[task]
  return <span className="vt-art" aria-hidden="true">
    <svg viewBox="0 0 220 130" fill="none" focusable="false"><Illustration /></svg>
  </span>
}
