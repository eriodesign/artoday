import { LOCALES, type Locale } from '@/i18n'
import { useLocale } from '@/stores/locale'
import { ParticleHeadline } from '@/components/ui/ParticleHeadline'

const headlines: Record<Locale, string> = {
  zh: '让灵感成像',
  en: 'Ideas into images',
  ko: '상상을 이미지로',
  ja: '想像を、かたちに',
  es: 'Ideas en imágenes',
  fr: 'De l’idée à l’image',
  de: 'Ideen werden Bilder',
}

const lines = LOCALES.map(({ code }) => ({ locale: code, text: headlines[code] }))

export function AccessHeadline() {
  const locale = useLocale()
  return <ParticleHeadline as="h2" className="access-headline" lines={lines}
    initial={lines.findIndex(line => line.locale === locale)} widthRatio={.74} />
}
