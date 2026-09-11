/**
 * Display formatting helpers (YouTube-style).
 */

/** Compact number: 999 -> "999", 1234 -> "1.2K", 45600 -> "45K", 3400000 -> "3.4M". */
function compact(n: number): string {
  const abs = Math.max(0, Math.floor(n))
  const units: Array<[number, string]> = [
    [1e9, 'B'],
    [1e6, 'M'],
    [1e3, 'K'],
  ]
  for (const [value, suffix] of units) {
    if (abs >= value) {
      const x = abs / value
      const rounded = x < 10 ? Math.floor(x * 10) / 10 : Math.floor(x)
      return `${rounded}${suffix}`
    }
  }
  return String(abs)
}

/** "1.2K" / "3.4M" — number only; append "views" yourself (see VideoCard). */
export function formatViews(count: number): string {
  return compact(count)
}

/** "1.2K subscribers" / "1 subscriber" — includes the word. */
export function formatSubs(count: number): string {
  const n = Math.max(0, Math.floor(count))
  return `${compact(n)} ${n === 1 ? 'subscriber' : 'subscribers'}`
}

/** Relative age from an ISO timestamp: "3 weeks ago", "just now". */
export function timeAgo(iso: string): string {
  const then = new Date(iso).getTime()
  if (Number.isNaN(then)) return ''
  const secs = Math.max(0, Math.floor((Date.now() - then) / 1000))
  const units: Array<[number, string]> = [
    [31536000, 'year'],
    [2592000, 'month'],
    [604800, 'week'],
    [86400, 'day'],
    [3600, 'hour'],
    [60, 'minute'],
  ]
  for (const [size, name] of units) {
    const v = Math.floor(secs / size)
    if (v >= 1) return `${v} ${name}${v === 1 ? '' : 's'} ago`
  }
  return 'just now'
}

/** Seconds -> "12:34" or "1:02:03". 0/invalid -> "0:00". */
export function formatDuration(totalSec: number): string {
  const sec = Number.isFinite(totalSec) ? Math.max(0, Math.floor(totalSec)) : 0
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = sec % 60
  const pad = (v: number) => String(v).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`
}
