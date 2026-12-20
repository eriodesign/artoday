import { useEffect, useRef } from 'react'
import { translateText, type Locale } from '@/i18n'
import { useLocaleStore } from '@/stores/locale'

const SKIP_TEXT_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'CODE', 'PRE', 'TEXTAREA', 'SVG'])
const SKIP_ATTR_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'CODE', 'PRE', 'SVG'])
const TRANSLATABLE_ATTRS = ['placeholder', 'data-placeholder', 'title', 'alt', 'aria-label', 'aria-description', 'aria-valuetext'] as const

const textOriginals = new WeakMap<Text, string>()
const textWritten = new WeakMap<Text, string>()
const attrOriginals = new WeakMap<Element, Map<string, string>>()
const attrWritten = new WeakMap<Element, Map<string, string>>()

function isContentEditable(el: Element): boolean {
  const ce = el.getAttribute('contenteditable')
  return ce === '' || ce === 'true' || ce === 'plaintext-only'
}

function isSkippedElement(el: Element | null, tags: Set<string>): boolean {
  let cur: Element | null = el
  while (cur) {
    if (tags.has(cur.tagName)) return true
    if (cur.hasAttribute('data-i18n-skip')) return true
    if (isContentEditable(cur) && !(cur === el && tags === SKIP_ATTR_TAGS)) return true
    cur = cur.parentElement
  }
  return false
}

function processTextNode(node: Text, locale: Locale, dict: Record<string, string>, checkAncestors: boolean) {
  if (checkAncestors) {
    const parent = node.parentElement
    if (!parent || isSkippedElement(parent, SKIP_TEXT_TAGS)) return
  }
  const current = node.nodeValue ?? ''
  if (!current) return

  const lastWritten = textWritten.get(node)
  let source = textOriginals.get(node)
  if (source === undefined || current !== lastWritten) {
    // Either first visit, or React updated this text node to a fresh source string.
    source = current
    textOriginals.set(node, source)
  }

  const next = locale === 'zh' ? source : translateText(source, locale, dict)
  if (next !== current) {
    textWritten.set(node, next)
    node.nodeValue = next
  } else {
    textWritten.set(node, current)
  }
}

function processElementAttrs(el: Element, locale: Locale, dict: Record<string, string>, checkAncestors: boolean) {
  if (checkAncestors && isSkippedElement(el, SKIP_ATTR_TAGS)) return
  let origMap = attrOriginals.get(el)
  let writtenMap = attrWritten.get(el)
  for (const attr of TRANSLATABLE_ATTRS) {
    const current = el.getAttribute(attr)
    if (current == null || current === '') continue
    const lastWritten = writtenMap?.get(attr)
    let source = origMap?.get(attr)
    if (source === undefined || current !== lastWritten) {
      source = current
      if (!origMap) {
        origMap = new Map()
        attrOriginals.set(el, origMap)
      }
      origMap.set(attr, source)
    }
    const next = locale === 'zh' ? source : translateText(source, locale, dict)
    if (!writtenMap) {
      writtenMap = new Map()
      attrWritten.set(el, writtenMap)
    }
    writtenMap.set(attr, next)
    if (next !== current) {
      el.setAttribute(attr, next)
    }
  }
}

function walkSubtree(root: Node, locale: Locale, dict: Record<string, string>) {
  if (root.nodeType === Node.TEXT_NODE) {
    processTextNode(root as Text, locale, dict, true)
    return
  }
  if (root.nodeType !== Node.ELEMENT_NODE) return
  const el = root as Element
  if (isSkippedElement(el, SKIP_ATTR_TAGS)) return

  processElementAttrs(el, locale, dict, false)
  // Do not descend into TEXTAREA or contenteditable text nodes, while still translating their own attributes above.
  if (el.tagName === 'TEXTAREA' || isContentEditable(el)) return

  // Reject entire skipped subtrees (e.g. <svg> icon paths, <code>, [data-i18n-skip]) in O(1)
  // instead of descending into every child and walking parentElement back to <html>.
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const elem = node as Element
        if (SKIP_ATTR_TAGS.has(elem.tagName) || elem.hasAttribute('data-i18n-skip')) {
          return NodeFilter.FILTER_REJECT
        }
        if (elem.tagName === 'TEXTAREA' || isContentEditable(elem)) {
          processElementAttrs(elem, locale, dict, false)
          return NodeFilter.FILTER_REJECT
        }
      }
      return NodeFilter.FILTER_ACCEPT
    },
  })
  let cur: Node | null = walker.nextNode()
  while (cur) {
    if (cur.nodeType === Node.TEXT_NODE) {
      processTextNode(cur as Text, locale, dict, false)
    } else if (cur.nodeType === Node.ELEMENT_NODE) {
      processElementAttrs(cur as Element, locale, dict, false)
    }
    cur = walker.nextNode()
  }
}

/**
 * Lossless, React-safe DOM translation layer for all 7 locales.
 * Preserves Text node references, never mutates input/textarea values, and
 * restores original Chinese text losslessly when switching back to `zh`.
 */
export function LocaleDomSync() {
  const locale = useLocaleStore((s) => s.locale)
  const dict = useLocaleStore((s) => s.dict)
  const init = useLocaleStore((s) => s.init)
  const hasTranslatedRef = useRef(false)

  useEffect(() => {
    void init()
  }, [init])

  useEffect(() => {
    if (typeof document === 'undefined' || !document.body) return
    // On cold boot in zh, no DOM node has been translated yet — skip walking document.body.
    if (locale === 'zh' && !hasTranslatedRef.current) return

    let applying = false
    const run = (fn: () => void) => {
      applying = true
      try {
        fn()
      } finally {
        applying = false
      }
    }

    run(() => walkSubtree(document.body, locale, dict))

    if (locale === 'zh') {
      hasTranslatedRef.current = false
      return
    }
    hasTranslatedRef.current = true

    const observer = new MutationObserver((records) => {
      if (applying) return
      run(() => {
        for (const rec of records) {
          if (rec.type === 'characterData' && rec.target.nodeType === Node.TEXT_NODE) {
            processTextNode(rec.target as Text, locale, dict, true)
          } else if (rec.type === 'attributes' && rec.target.nodeType === Node.ELEMENT_NODE) {
            processElementAttrs(rec.target as Element, locale, dict, true)
          } else if (rec.type === 'childList') {
            rec.addedNodes.forEach((n) => walkSubtree(n, locale, dict))
          }
        }
      })
    })

    observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: [...TRANSLATABLE_ATTRS],
    })

    return () => observer.disconnect()
  }, [locale, dict])

  return null
}
