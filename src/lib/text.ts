/** Judul postingan → nama file yang aman di Windows, macOS, dan Android. */
export function fileName(title: string | undefined, fallback: string): string {
  const clean = (title ?? '')
    .replace(/https?:\/\/\S+/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*#]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const short = [...clean]
    .slice(0, 80)
    .join('')
    .replace(/[. ]+$/, '')
  return short || fallback
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / 1024 / 1024).toLocaleString('id-ID', { maximumFractionDigits: 1 })} MB`
}
