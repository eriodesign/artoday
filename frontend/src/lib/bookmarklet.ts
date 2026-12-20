/**
 * For sites that block server fetching, the bookmarklet reads image URLs and a title from the signed-in
 * page without reading cookies or issuing requests. Pass them in the /import fragment to keep them out of
 * server logs. The server validates, upgrades and deduplicates only those images.
 */

// Keep this cross-site script dependency-free and ES5-compatible. Never read cookies or storage.
function collector(origin: string) {
  var seen: Record<string, 1> = {}
  var list: string[] = []
  var cdn = /alicdn\.com|tbcdn\.cn|taobaocdn\.com|360buyimg\.com|media-amazon\.com|images-amazon\.com|cdn\.shopify\.com|\/cdn\/shop\/|pddpic\.com|yangkeduo\.com|vipshop|vimg\.cn/
  function norm(raw: string): string | null {
    try {
      var x = new URL(raw, location.href)
      if (!/^https?:$/.test(x.protocol)) return null
      var h = x.hostname
      var p = x.pathname
      if (/alicdn\.com|tbcdn\.cn|taobaocdn\.com/.test(h)) {
        p = p.replace(/(\.(?:jpe?g|png|gif|webp))_[^/]*$/i, '$1').replace(/\.\d+x\d+\.(jpe?g|png|gif|webp)$/i, '.$1')
        x.search = ''
      } else if (/360buyimg\.com/.test(h)) {
        p = p.replace(/\/s\d+x\d+_jfs\//, '/jfs/').replace(/\/n\d+\//, '/n0/').replace(/(\.(?:jpe?g|png))(?:!q\d+)?(?:\.dpg)?(?:\.(?:webp|avif))?$/i, '$1')
        x.search = ''
      } else if (/media-amazon\.com|images-amazon\.com/.test(h)) {
        p = p.replace(/\._[a-z0-9,_\-]+_\.(jpe?g|png|gif|webp)$/i, '.$1')
        x.search = ''
      } else if (h === 'cdn.shopify.com' || p.indexOf('/cdn/shop/') >= 0) {
        p = p.replace(/_(?:\d+x\d*|x\d+|pico|icon|thumb|small|compact|medium|large|grande|original|master)(?:@\dx)?(?:_crop_[a-z]+)?\.(jpe?g|png|gif|webp)$/i, '.$1')
        x.search = ''
      }
      x.pathname = p
      x.hash = ''
      return x.href
    } catch (e) {
      return null
    }
  }
  function add(raw: string | null | undefined) {
    if (!raw || /^(data|blob):/.test(raw)) return
    var n = norm(raw)
    if (!n || seen[n]) return
    seen[n] = 1
    list.push(n)
  }
  var metas = document.querySelectorAll('meta[property="og:image"],meta[name="og:image"]')
  for (var i = 0; i < metas.length; i++) add((metas[i] as HTMLMetaElement).content)
  var imgs = document.querySelectorAll('img')
  for (var j = 0; j < imgs.length; j++) {
    var im = imgs[j] as HTMLImageElement
    var u = im.getAttribute('data-src') || im.getAttribute('data-ks-lazyload') || im.getAttribute('data-lazy-img') || im.getAttribute('data-original') || im.currentSrc || im.src
    if (!u) continue
    var r = im.getBoundingClientRect()
    // Count large displayed images even when lazy loading still shows a 1 × 1 placeholder.
    var big = (im.naturalWidth || 0) >= 300 || (im.naturalHeight || 0) >= 300 || r.width >= 200 || r.height >= 200
    var tiny = r.width > 0 && r.width < 24 && r.height < 24
    if (big || (cdn.test(u) && !tiny)) add(u)
  }
  var t = document.querySelector('meta[property="og:title"]') as HTMLMetaElement | null
  var h1 = document.querySelector('h1') as HTMLElement | null
  var title = (t && t.content) || (h1 && h1.innerText) || document.title || ''
  var payload = { v: 1, page_url: location.href, title: title.replace(/\s+/g, ' ').trim().slice(0, 200), images: list.slice(0, 80) }
  window.open(origin + '/import#' + encodeURIComponent(JSON.stringify(payload)), '_blank')
}

/** Set the javascript: bookmarklet through ref.setAttribute because React 19 blocks the scheme in href. */
export function bookmarkletHref(origin = location.origin) {
  return `javascript:(${collector.toString()})(${JSON.stringify(origin)});void 0`
}

export interface ImportPayload {
  v: number
  page_url: string
  title: string
  images: string[]
}

const STASH = 'creator.importPayload'

/** Read the /import fragment into sessionStorage before login redirects can discard it. */
export function readImportPayload(): ImportPayload | null {
  try {
    const raw = location.hash.length > 1 ? decodeURIComponent(location.hash.slice(1)) : sessionStorage.getItem(STASH)
    if (!raw) return null
    const p = JSON.parse(raw)
    if (!p || typeof p.page_url !== 'string' || !Array.isArray(p.images)) return null
    if (location.hash.length > 1) sessionStorage.setItem(STASH, raw)
    return { v: 1, page_url: p.page_url, title: String(p.title ?? ''), images: p.images.filter((u: any) => typeof u === 'string' && /^https?:\/\//.test(u)).slice(0, 80) }
  } catch {
    return null
  }
}

export function clearImportPayload() {
  try { sessionStorage.removeItem(STASH) } catch { /* ignore */ }
}
