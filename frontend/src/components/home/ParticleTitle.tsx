import { useMemo } from 'react'
import type { Locale } from '@/i18n'
import { useLocale } from '@/stores/locale'
import { ParticleHeadline } from '@/components/ui/ParticleHeadline'
import '@/styles/homeParticles.css'

const PHRASES: Record<Locale, string[]> = {
  zh: ['今天，你想创作什么？', '让商品成为画面主角', '用一张图，讲个故事', '把灵感拍成短片'],
  en: ['What will you create today?', 'Put your product in the spotlight', 'Tell a story in one frame', 'Turn ideas into short films'],
  ko: ['오늘 무엇을 만들어 볼까요?', '상품을 화면의 주인공으로', '한 장의 이미지로 이야기를', '아이디어를 짧은 영상으로'],
  ja: ['今日は何を創りますか？', '商品を画面の主役に', '一枚の画で物語を語る', 'アイデアをショート動画に'],
  es: ['¿Qué quieres crear hoy?', 'Haz que tu producto brille', 'Cuenta una historia en una imagen', 'Convierte ideas en videos'],
  fr: ['Que voulez-vous créer ?', 'Mettez vos produits en lumière', 'Racontez une histoire en une image', 'Transformez vos idées en films'],
  de: ['Was möchtest du heute erschaffen?', 'Setze Produkte perfekt in Szene', 'Erzähle eine Geschichte in einem Bild', 'Verwandle Ideen in Kurzfilme'],
}

export function ParticleTitle() {
  const locale = useLocale()
  const lines = useMemo(() => PHRASES[locale].map(text => ({ text, locale })), [locale])
  return <ParticleHeadline as="h1" className="particle-title" lines={lines} pauseOnHover />
}
