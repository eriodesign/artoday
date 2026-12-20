/**
 * The first-party CDN that the backend publishes `/storage/` files to
 * (R2_PUBLIC_BASE). Configure at build time:
 *   VITE_CDN_HOSTS          comma-separated hosts, e.g. cdn.example.com
 *   VITE_CDN_STORAGE_PREFIX path that mirrors /storage/ (default assets/creator/storage)
 * With no host configured every remote link is treated as external.
 */
const hosts = String(import.meta.env.VITE_CDN_HOSTS || '')
  .split(',').map((h) => h.trim().toLowerCase()).filter(Boolean)
const storagePrefix = '/' + String(import.meta.env.VITE_CDN_STORAGE_PREFIX || 'assets/creator/storage').replace(/^\/+|\/+$/g, '') + '/'

export function isCdnHost(hostname: string): boolean {
  return hosts.includes(hostname.toLowerCase())
}

/** An http(s) link on the first-party CDN. */
export function isCdnUrl(value?: string | null): boolean {
  if (!value || !hosts.length || !/^https?:\/\//i.test(value)) return false
  try {
    const url = new URL(value)
    return !url.username && isCdnHost(url.hostname)
  } catch {
    return false
  }
}

/** The `/storage/…` path of a CDN copy of a stored file, or null. */
export function cdnStoragePath(value: string): string | null {
  if (!isCdnUrl(value)) return null
  const { pathname } = new URL(value)
  return pathname.startsWith(storagePrefix) ? '/storage/' + pathname.slice(storagePrefix.length) : null
}
