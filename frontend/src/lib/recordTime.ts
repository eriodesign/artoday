export const defaultTimeZone = 'Asia/Shanghai'

export const timeZones: [string, string][] = [
  [defaultTimeZone, '北京 UTC+8'],
  ['Asia/Hong_Kong', '香港 UTC+8'],
  ['Asia/Taipei', '台北 UTC+8'],
  ['Asia/Singapore', '新加坡 UTC+8'],
  ['Asia/Tokyo', '东京 UTC+9'],
  ['Asia/Seoul', '首尔 UTC+9'],
  ['Asia/Bangkok', '曼谷 UTC+7'],
  ['Asia/Kolkata', '新德里 UTC+5:30'],
  ['Asia/Dubai', '迪拜 UTC+4'],
  ['Europe/London', '伦敦'],
  ['Europe/Paris', '巴黎'],
  ['Europe/Berlin', '柏林'],
  ['America/New_York', '纽约'],
  ['America/Chicago', '芝加哥'],
  ['America/Los_Angeles', '洛杉矶'],
  ['Australia/Sydney', '悉尼'],
  ['UTC', '协调世界时 UTC'],
]

// Our SQL DATETIME values are Beijing wall time. ISO offsets and Z are absolute.
export function recordDate(raw: string) {
  const value = raw.trim().replace(' ', 'T')
  return new Date(/^\d{4}-\d\d-\d\d$/.test(value) ? value + 'T00:00:00+08:00'
    : /(Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : value + '+08:00')
}

const formatters = new Map<string, Intl.DateTimeFormat>()
export function formatRecordTime(raw: string, zone = defaultTimeZone, seconds = false) {
  if (!raw) return ''
  const date = recordDate(raw)
  if (!Number.isFinite(date.getTime())) return raw
  const timeZone = timeZones.some(([key]) => key === zone) ? zone : defaultTimeZone
  let fmt = formatters.get(timeZone)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    })
    formatters.set(timeZone, fmt)
  }
  const parts = Object.fromEntries(fmt.formatToParts(date).map(({ type, value }) => [type, value]))
  return parts.year + '-' + parts.month + '-' + parts.day + ' ' + parts.hour + ':' + parts.minute + (seconds ? ':' + parts.second : '')
}
