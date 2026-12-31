import { useRef, useState, type DragEvent, type FormEvent } from 'react'
import {
  produce,
  RESOLVERS,
  save,
  type Produced,
  type Progress,
} from './lib/downloader'
import { IMAGE_SIZES } from './lib/image'
import {
  extractUrl,
  platformName,
  PLATFORMS,
  platformsFor,
  sourceFor,
} from './lib/platforms'
import { resolveFiles } from './lib/sources/local'
import { AUDIO_QUALITIES, RESOLUTIONS } from './lib/sources/youtube'
import { formatBytes } from './lib/text'
import {
  UserError,
  type Kind,
  type MediaItem,
  type PlatformId,
  type Quality,
} from './lib/types'

const KINDS: { id: Kind; name: string }[] = [
  { id: 'image', name: 'Gambar' },
  { id: 'audio', name: 'MP3' },
  { id: 'video', name: 'MP4' },
]

/** Menu kualitas untuk kombinasi yang sedang dipilih, atau null bila tidak ada. */
function qualityMenu(kind: Kind, platform: PlatformId) {
  if (kind === 'image') return { label: 'Resolusi', options: IMAGE_SIZES }
  if (platform !== 'youtube') return null
  return kind === 'video'
    ? { label: 'Resolusi', options: RESOLUTIONS }
    : { label: 'Kualitas', options: AUDIO_QUALITIES }
}

export function App() {
  const [kind, setKind] = useState<Kind>('video')
  const [platform, setPlatform] = useState<PlatformId>('youtube')
  const [quality, setQuality] = useState<Record<Kind, Quality>>({
    image: 'original',
    audio: 320_000,
    video: 1080,
  })
  const [sharpen, setSharpen] = useState(true)
  const [link, setLink] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [linkError, setLinkError] = useState('')
  const [failure, setFailure] = useState('')
  const [progress, setProgress] = useState<Progress | null>(null)
  const [items, setItems] = useState<MediaItem[]>([])
  const [saved, setSaved] = useState<Produced[]>([])
  const task = useRef<AbortController | null>(null)
  const linkInput = useRef<HTMLInputElement>(null)

  const busy = progress !== null
  const buttonName =
    platform === 'youtube' && kind === 'audio' && quality.audio === 'original'
      ? 'M4A'
      : KINDS.find(k => k.id === kind)!.name
  const menu = qualityMenu(kind, platform)
  const example = PLATFORMS.find(p => p.id === platform)!.example
  const external = platform === 'external'
  const uploaded = external ? files : []

  function reset() {
    setFailure('')
    setItems([])
    setSaved([])
  }

  function changeLink(value: string) {
    setLink(value)
    setLinkError('')
    const url = extractUrl(value)
    const detected = url && sourceFor(url, kind)
    if (detected) setPlatform(detected)
  }

  function changeKind(next: Kind) {
    setKind(next)
    setLinkError('')
    reset()
    const url = extractUrl(link)
    const detected = url && sourceFor(url, next)
    if (detected) setPlatform(detected)
    else if (platform === 'external' && next !== 'image') setPlatform('youtube')
  }

  function chooseFiles(list: FileList) {
    if (!list.length) return
    setFiles([...list])
    setKind('image')
    setPlatform('external')
    // Gambar dari perangkat diunggah untuk diperbesar, jadi Asli tidak berguna.
    if (quality.image === 'original') setQuality({ ...quality, image: 2160 })
    setLinkError('')
    reset()
  }

  function clearFiles() {
    setFiles([])
    reset()
    requestAnimationFrame(() => linkInput.current?.focus())
  }

  function dropFiles(event: DragEvent) {
    // Tanpa ini browser meninggalkan halaman dan membuka gambarnya.
    event.preventDefault()
    if (!busy) chooseFiles(event.dataTransfer.files)
  }

  function rejectLink(message: string) {
    setLinkError(message)
    linkInput.current?.focus()
  }

  /** Menjalankan satu pekerjaan yang bisa dibatalkan dan merapikan statusnya setelah selesai. */
  async function run(
    work: (signal: AbortSignal) => Promise<void>,
    label = 'Membaca link'
  ) {
    const controller = new AbortController()
    task.current = controller
    setFailure('')
    setSaved([])
    setProgress({ label, ratio: null })
    try {
      await work(controller.signal)
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof UserError) return setFailure(error.message)
      console.error(error)
      setFailure('File ini gagal diproses. Coba lagi, atau pakai link lain.')
    } finally {
      setProgress(null)
      task.current = null
    }
  }

  async function saveItems(list: MediaItem[], signal: AbortSignal) {
    for (const [i, item] of list.entries()) {
      const prefix = list.length > 1 ? `${i + 1} dari ${list.length}: ` : ''
      const result = await produce(
        item,
        { size: quality.image, sharpen },
        signal,
        p => setProgress({ ...p, label: prefix + p.label })
      )
      save(result.file)
      setSaved(previous => [...previous, result])
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    reset()

    if (uploaded.length) {
      const list = resolveFiles(uploaded, quality.image)
      void run(signal => saveItems(list, signal), 'Menyiapkan gambar')
      return
    }

    const url = extractUrl(link)
    if (!url)
      return rejectLink(
        external
          ? 'Tempel link atau unggah gambar dulu.'
          : 'Tempel link-nya dulu.'
      )
    const detected = sourceFor(url, kind)
    if (!detected)
      return rejectLink(
        'Link harus dari YouTube, Instagram, Facebook, atau TikTok. Situs lain hanya bisa di tab Gambar.'
      )
    if (detected !== platform)
      return rejectLink(
        detected === 'external'
          ? `Ini bukan link ${platformName(platform)}. Pilih Eksternal sebagai sumbernya.`
          : `Ini link ${platformName(detected)}. Pilih ${platformName(detected)} sebagai sumbernya.`
      )

    void run(async signal => {
      const found = await RESOLVERS[platform](url, kind, signal, {
        maxHeight: Number(quality.video),
        audioQuality: quality.audio,
      })
      if (!found.length)
        throw new UserError('Tidak ada file yang bisa diunduh dari link ini.')
      if (found.length > 1) setItems(found)
      else await saveItems(found, signal)
    })
  }

  return (
    <main onDragOver={event => event.preventDefault()} onDrop={dropFiles}>
      <h1>Unduh dari link</h1>

      <form onSubmit={submit} noValidate>
        <fieldset className="kinds" disabled={busy}>
          <legend className="visually-hidden">Format</legend>
          {KINDS.map(({ id, name }) => (
            <label key={id}>
              <input
                type="radio"
                name="kind"
                value={id}
                checked={kind === id}
                onChange={() => changeKind(id)}
              />
              <span>{name}</span>
            </label>
          ))}
        </fieldset>

        <div className="fields">
          <div className="field">
            <label htmlFor="platform">Sumber</label>
            <select
              id="platform"
              name="platform"
              value={platform}
              disabled={busy}
              onChange={event => {
                setPlatform(event.target.value as PlatformId)
                setLinkError('')
                reset()
              }}>
              {platformsFor(kind).map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </div>

          {menu && (
            <div className="field field-quality">
              <label htmlFor="quality">{menu.label}</label>
              <select
                id="quality"
                name="quality"
                value={quality[kind]}
                disabled={busy}
                onChange={event => {
                  const { value } = event.target
                  setQuality({
                    ...quality,
                    [kind]: value === 'original' ? value : Number(value),
                  })
                  // Gambar di galeri tetap berlaku; resolusinya diterapkan saat disimpan.
                  if (kind !== 'image') reset()
                }}>
                {menu.options.map(({ value, name }) => (
                  <option key={value} value={value}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {uploaded.length > 0 ? (
            <div className="field field-link">
              <span className="field-name">Gambar</span>
              <div className="chosen">
                <span>
                  {uploaded.length === 1
                    ? uploaded[0].name
                    : `${uploaded.length} gambar`}
                </span>
                <button
                  type="button"
                  className="quiet"
                  disabled={busy}
                  onClick={clearFiles}>
                  Hapus
                </button>
              </div>
            </div>
          ) : (
            <div className="field field-link">
              <label htmlFor="link">Link</label>
              <input
                ref={linkInput}
                id="link"
                name="link"
                type="text"
                inputMode="url"
                enterKeyHint="go"
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                placeholder={example}
                value={link}
                disabled={busy}
                required
                aria-invalid={linkError !== ''}
                aria-describedby={linkError ? 'link-error' : undefined}
                onChange={event => changeLink(event.target.value)}
                onFocus={event => event.target.select()}
              />
            </div>
          )}
        </div>
        {linkError && (
          <p id="link-error" className="error">
            {linkError}
          </p>
        )}

        {external && (
          <label className="upload">
            <input
              type="file"
              name="upload"
              accept="image/*"
              multiple
              disabled={busy}
              onChange={event => {
                chooseFiles(event.target.files!)
                // Supaya file yang sama bisa dipilih lagi setelah dihapus.
                event.target.value = ''
              }}
            />
            <span>
              {uploaded.length > 0
                ? 'Ganti gambar'
                : 'Atau unggah gambar dari perangkat'}
            </span>
          </label>
        )}

        {kind === 'image' && quality.image !== 'original' && (
          <label className="option">
            <input
              type="checkbox"
              name="sharpen"
              checked={sharpen}
              disabled={busy}
              onChange={event => setSharpen(event.target.checked)}
            />
            <span>
              Pertajam dengan AI
              <small>
                Detail yang kurang ditebak AI, jadi bisa sedikit berbeda dari
                aslinya. Prosesnya lebih lama.
              </small>
            </span>
          </label>
        )}

        <button type="submit" className="primary" disabled={busy}>
          {uploaded.length > 0 ? 'Perbesar Gambar' : `Unduh ${buttonName}`}
        </button>
      </form>

      {progress && (
        <section className="progress" aria-label="Proses unduhan">
          <div className="progress-head">
            <label htmlFor="progress">{progress.label}</label>
            {progress.ratio !== null && (
              <span>{Math.round(progress.ratio * 100)}%</span>
            )}
            <button
              type="button"
              className="quiet"
              onClick={() => task.current?.abort()}>
              Batalkan
            </button>
          </div>
          <progress id="progress" value={progress.ratio ?? undefined} />
        </section>
      )}

      {failure && (
        <p role="alert" className="error">
          {failure}
        </p>
      )}

      {items.length > 0 && (
        <section aria-labelledby="items-title">
          <div className="section-head">
            <h2 id="items-title">{items.length} file ditemukan</h2>
            <button
              type="button"
              className="quiet"
              disabled={busy}
              onClick={() => run(signal => saveItems(items, signal))}>
              Unduh semua
            </button>
          </div>
          <ul className="grid">
            {items.map((item, i) => (
              <li key={item.name}>
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`Unduh file ${i + 1}, ${item.label}`}
                  onClick={() => run(signal => saveItems([item], signal))}>
                  {item.thumb && (
                    <img
                      src={item.thumb}
                      alt=""
                      loading="lazy"
                      referrerPolicy="no-referrer"
                    />
                  )}
                  <span>{item.label}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div role="status">
        {saved.length > 0 && !busy && (
          <ul className="saved">
            {saved.map(({ file, detail }) => (
              <li key={file.name}>
                <div>
                  <strong>{file.name}</strong>
                  <span>
                    Tersimpan, {formatBytes(file.size)}
                    {detail && `, ${detail}`}
                  </span>
                </div>
                <button
                  type="button"
                  className="quiet"
                  onClick={() => save(file)}>
                  Simpan lagi
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </main>
  )
}
