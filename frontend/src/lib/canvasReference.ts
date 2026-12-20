// Resolve the deliverable after text wires and template slots have been merged.
// Mentioning a cover as the object of an edit does not request a new flat page.
export type ReferenceScope = 'scene' | 'cover' | 'artwork'

const excludeScene = /(?:不要|去掉|去除|禁止|不需要|不含|不保留|without |no )[^,。;\n]{0,16}?(?:商品图|主图|实拍|样机|效果图|拍摄背景|背景|手部|场景|透视|mockups?|product photos?)/g
const photo = /商品主图|电商主图|保留(?:原图|照片|原有)?的?(?:背景|场景|透视|手|整张|所有书)|(?:制作|做|生成|拍摄|输出|保留|展示).{0,16}(?:商品图|样机|效果图|实拍照|摆拍)|\b(?:mockups?|product photos?)\b/
const otherCover = /(?:视频|直播|小红书|短视频|专辑|社交媒体|公众号|频道)封面|\b(?:thumbnail|album cover|video cover)\b/
const localEdit = /(?:保留|修改|更改|模糊|去除|去掉|替换|翻译|更换|换掉|不要改动)[^,。;\n]{0,12}(?:封面|封底|书皮)(?!设计)|(?:只|仅)(?:改|换|替换|翻译|把|将).{0,12}封面|(?:不要|不用|无需)(?:制作|生成)?封面|\b(?:change|replace|translate) (?:only )?(?:the )?(?:text|title|colou?r)\b/
const design = /(?:制作|设计|生成|提取|还原|绘制|出一|做|想要|需要|只要|印刷|打印|单独|单张)[^。;\n]{0,32}(?:封面|封底|书皮)/
const page = /(?:封面|封底|书皮)(?:设计|平面稿|印刷稿|原稿|可打印|可印刷|用于印刷|用于打印)|^[\p{L}\d ]{0,16}(?:封面|封底|书皮)[.!。]?$/u
const bookCover = /\b(?:book|workbook|notebook|journal|front|back) cover\b|本の表紙|表紙デザイン|책 표지|공책 표지|portada (?:de|del)|couverture (?:du|de)|buchcover/
const artwork = /(?:提取|单独|平铺|只要|还原).{0,16}(?:图案|印花|标签|包装正面)|(?:图案|印花|标签|包装).{0,8}(?:平面稿|印刷稿)|\bextract (?:the )?(?:pattern|label|artwork)\b/

export function inferReferenceScope(description: string): ReferenceScope {
  const brief = description.normalize('NFKC').trim().toLowerCase().replace(excludeScene, '')
  if (!brief || photo.test(brief) || otherCover.test(brief)) return 'scene'
  if (/(?:单独|只要|提取|印刷|用于打印)[^,。;\n]{0,12}(?:封面|封底|书皮)(?!上的|图案)|(?:封面|封底|书皮)(?:平面稿|印刷稿|用于印刷|用于打印)/.test(brief) && !artwork.test(brief)) return 'cover'
  if (localEdit.test(brief)) return 'scene'
  if (artwork.test(brief)) return 'artwork'
  if (design.test(brief) || page.test(brief) || bookCover.test(brief)) return 'cover'
  return 'scene'
}

export function referenceScope(prompt: string, choice?: string): ReferenceScope {
  return choice === 'scene' || choice === 'cover' || choice === 'artwork' ? choice : inferReferenceScope(prompt)
}
