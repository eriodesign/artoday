// Cover images of the video templates. Import the two seed images so Vite
// ships them even on hosts without the prompt library.
import drama from '../../../public/promptseed/705111e7-40ca-47e3-8bf2-f0c5d7ca002b.webp'
import ugc from '../../../public/promptseed/c0e120f0-d2bb-43e5-8fac-10c15d1b86a8.webp'

export const templateCovers: Record<string, string> = {
  drama, ugc,
  product_ad: '/market/product_poster-example-sm.webp',
  lookbook: '/market/garment_visual-example-sm.webp',
  unboxing: '/market/product_main-example-sm.webp',
  story_film: '/market/story_frames-cover-sm.webp',
}
