import { useId, type ReactElement } from 'react'
import { letteringStyle, letteringStyles } from '@/lib/displayLettering'
import { useT } from '@/stores/locale'
import './LetteringPicker.css'

// All eight studies spell 光合. Using the same two glyphs exposes differences
// in stroke construction and spacing even on devices without Chinese fonts.
type StyleId = typeof letteringStyles[number]['id']
const specimens = {
  open: <g fill="none" stroke="currentColor" strokeWidth="2.4">
    <path d="M50 9V39 M19 16L34 32 M80 16L65 32 M7 45H92 M37 45V59Q37 64 32 69L11 90H27 M62 52V82Q62 88 68 88H85Q91 88 91 82V72" />
    <path d="M130 43L168 12Q172 9 176 12L214 43 M151 43H192 M144 88V59H194Q200 59 200 65V88H151" />
  </g>,
  contrast: <g fill="currentColor" transform="translate(9 0) scale(.92 1)">
    <path d="M45 6L60 9 55 12V46H45Z M14 15Q40 25 32 35Q27 41 24 32Q21 22 14 15 M61 39Q71 23 75 11L89 19 83 20Q74 31 61 39 M5 44H77L84 35 96 46H6Z M32 46H43Q42 83 4 94Q32 78 32 46 M56 46H66V80Q66 83 70 83H80Q85 83 88 61L90 80Q101 90 85 92H67Q56 92 56 84Z"/>
    <path d="M161 5L177 9 174 12Q191 31 222 36Q214 40 212 49Q184 36 171 13Q151 39 119 50Q149 30 161 5 M144 42H181L188 34 198 44H145Z M136 54L148 59H191L197 53 207 61 202 64V92L191 94V87H147V92L136 94Z M147 61V85H191V61Z" fillRule="evenodd"/>
  </g>,
  speed: <g fill="currentColor" transform="translate(15 4) skewX(-12) scale(.91 .93)">
    <path d="M42 6H62V40H42ZM10 12H30L38 35H19ZM78 12H100L81 35H61ZM5 40H103L94 55H73V74H85L91 64H105L99 89H54V55H44L38 73 20 89H-2L20 67 24 55H-5Z"/>
    <path d="M157 6H184L223 39H197L170 17 139 40H110ZM140 36H197L191 48H132ZM120 53H214V89H120ZM140 65V77H194V65Z" fillRule="evenodd"/>
  </g>,
  ribbon: <g fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M17 20Q36 42 36 33Q34 26 18 20 M50 46C59 25 63 5 55 8Q48 11 50 46 M64 35Q95 5 79 18L64 35 M6 53Q72 35 92 43Q66 46 39 46C39 78 -4 100 10 81Q17 73 30 70 M63 43C36 138 128 55 163 14Q170 5 169 16Q181 36 216 38 M146 48Q179 38 190 43Q191 48 153 47 M141 63Q135 65 141 89Q142 59 154 60L191 56Q202 55 197 64L187 82Q155 90 141 85C130 78 196 76 209 88"/>
  </g>,
  carved: <g fillRule="evenodd" fill="currentColor">
    <path d="M9 9L102 7 101 93 10 92Z M50 15H61V44H95V52H74V77H86V59H94L93 86H65L64 52H47V76L34 86H17V78H28L37 71V52H16V44H50Z M18 16H26L28 29H43V37H20Z M85 16L94 15 91 37H68V29H84Z"/>
    <path d="M111 7L205 9 204 92 110 93Z M118 37L153 15H164L198 37V47L158 23 118 47Z M134 41H182V48H134Z M121 54H195V85H121Z M131 62V77H185V62Z"/>
  </g>,
  soft: <g fill="none" stroke="currentColor" strokeWidth="14" strokeLinecap="round" strokeLinejoin="round">
    <path d="M49 13V45M19 20L28 31M79 20L70 31M10 48Q51 45 89 48M35 49Q35 77 14 85M62 49Q55 92 83 83Q89 81 89 73"/>
    <path d="M124 43Q145 32 160 15Q166 8 172 16Q187 33 206 40M148 44H181M139 63Q165 60 191 62L190 86H138Z"/>
  </g>,
  pixel: <path fill="currentColor" fillRule="evenodd" d="M46 6H57V45H94V56H73V82H87V70H98V92H62V56H41V73H33V83H24V92H5V82H18V73H27V56H6V45H46Z M13 14H24V24H34V35H23V25H13Z M79 14H90V25H80V35H69V24H79Z M157 6H172V15H184V24H197V33H210V44H192V35H180V26H169V17H160V26H149V35H137V44H119V33H132V24H145V15H157Z M142 41H187V51H142Z M130 59H199V92H130Z M142 69V82H187V69Z" />,
  brush: <g fill="currentColor" transform="translate(3 1) skewX(-4)">
    <path d="M53 4Q72 10 63 22L50 49 54 19 50 9ZM19 18Q44 22 38 38Q26 35 19 18 M65 35L85 9 94 15Q85 28 65 35M8 48Q68 34 99 37L87 43 92 45 21 54Z M40 49L51 54Q44 79 4 94L31 70 12 83Q35 60 40 49 M63 45L70 50Q43 92 87 75L98 60 95 75 103 84Q44 98 54 71Z"/>
    <path d="M164 4L180 12Q167 35 108 55L145 33 121 43Q156 19 164 4 M170 14Q192 29 224 33L206 44Q186 37 170 14 M142 45L185 33 194 40 150 50Z M134 58Q153 58 144 94Z M143 60L196 49 208 56 192 76 202 82 145 87 149 79 181 74 190 59 152 67Z"/>
  </g>,
} satisfies Record<StyleId, ReactElement>

export function LetteringPicker({ value, onChange }: { value?: string; onChange: (id: string) => void }) {
  const t = useT()
  const name = useId()
  const current = letteringStyle(value)
  return <details className="mk-lettering">
    <summary>{t('艺术字灵感')} · {t(current?.label ?? '自动')}</summary>
    <p>{t('只影响创意标题。样字展示笔法，实际文字由商品和文案决定。')}</p>
    <fieldset aria-label={t('艺术字灵感')}>
      <label className="mk-lettering-auto">
        <input type="radio" name={name} checked={!current} onChange={() => onChange('')} />
        {t('自动选择，优先参考上传的字形')}
      </label>
      {letteringStyles.map(style => (
        <label key={style.id}>
          <input type="radio" name={name} checked={current === style} onChange={() => onChange(style.id)} />
          <svg viewBox="-6 -2 230 104" aria-hidden="true">{specimens[style.id]}</svg>
          <span>{t(style.label)}</span>
        </label>
      ))}
    </fieldset>
  </details>
}
