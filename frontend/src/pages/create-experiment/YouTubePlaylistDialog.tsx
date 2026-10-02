import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { ApiError } from '../../api/client.ts'
import { importYouTubePlaylist } from '../../api/endpoints.ts'
import Spinner from '../../components/Spinner.tsx'
import { useEmailVerificationGate } from '../../lib/emailVerificationGate.ts'
import { PLAYLIST_IMPORT_LIMITS } from '../../lib/experimentContract.ts'
import { useModalFocus } from '../../lib/modalFocus.ts'
import {
  appendPlaylistVideos,
  playlistImportProblem,
  playlistImportSummary,
  type PlaylistImportProblem,
} from '../../lib/youtubePlaylist.ts'

interface YouTubePlaylistDialogProps {
  /** The study's video list (dataset mode "Import video IDs"). */
  videoIds: string
  setVideoIds: (value: string) => void
  /** Stable (useCallback): the dialog's focus handling depends on it. */
  onClose: () => void
}

/**
 * "Import a YouTube playlist": the playlist link and the researcher's own
 * YouTube Data API key go to `POST /research/youtube/playlist-items`; the
 * videos it returns are appended to the video list (repeats left out, playlist
 * order kept), which stays editable. Like the dashboard's enrichment key, the
 * key is never stored: it lives in this dialog (so several playlists can be
 * imported in a row) and is forgotten when the dialog closes. Rendered in a
 * portal, outside the builder's form.
 */
export default function YouTubePlaylistDialog({ videoIds, setVideoIds, onClose }: YouTubePlaylistDialogProps) {
  const dialogRef = useRef<HTMLFormElement>(null)
  const playlistRef = useRef<HTMLInputElement>(null)
  const keyRef = useRef<HTMLInputElement>(null)
  const controllerRef = useRef<AbortController | null>(null)
  const emailGate = useEmailVerificationGate()
  const [playlist, setPlaylist] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<PlaylistImportProblem | null>(null)
  const [summary, setSummary] = useState<string[] | null>(null)

  const close = useCallback(() => {
    controllerRef.current?.abort()
    onClose()
  }, [onClose])
  useModalFocus(dialogRef, { open: true, onClose: close })
  useEffect(() => () => controllerRef.current?.abort(), [])

  function fail(next: PlaylistImportProblem) {
    setProblem(next)
    const field = next.field === 'key' ? keyRef.current : next.field === 'playlist' ? playlistRef.current : null
    field?.focus()
  }

  async function runImport() {
    if (busy) return
    setSummary(null)
    if (!playlist.trim()) {
      fail({ message: 'Paste the link of a YouTube playlist, or its id.', field: 'playlist' })
      return
    }
    if (!apiKey.trim()) {
      fail({ message: 'Enter your YouTube Data API key: this server has none, each researcher uses their own.', field: 'key' })
      return
    }
    const gateRequest = {
      actionLabel: 'Import playlist',
      retry: () => void runImport(),
      keptNote: 'The playlist link and key stay in the dialog while you confirm your address.',
    }
    if (!emailGate.ensureVerified(gateRequest)) return

    setProblem(null)
    setBusy(true)
    const controller = new AbortController()
    controllerRef.current = controller
    try {
      const result = await importYouTubePlaylist({ playlist, youtubeApiKey: apiKey }, { signal: controller.signal })
      const append = appendPlaylistVideos(videoIds, result.items)
      if (append.added > 0) setVideoIds(append.videoIds)
      setSummary(playlistImportSummary(result, append))
      setPlaylist('')
    } catch (error) {
      if (controller.signal.aborted || (error instanceof ApiError && error.code === 'ABORTED')) return
      if (emailGate.handleError(error, gateRequest)) return
      fail(playlistImportProblem(error))
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null
        setBusy(false)
      }
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    // A portal's events still bubble through React to the builder's form.
    event.stopPropagation()
    void runImport()
  }

  return createPortal(
    <div className="builder-publish-backdrop" role="presentation" onMouseDown={busy ? undefined : close}>
      <form
        ref={dialogRef}
        className="builder-publish-dialog builder-playlist-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="playlist-import-title"
        aria-describedby="playlist-import-description"
        aria-busy={busy}
        noValidate
        onMouseDown={(event) => event.stopPropagation()}
        onSubmit={onSubmit}
      >
        <h2 id="playlist-import-title">Import a YouTube playlist</h2>
        <p id="playlist-import-description">
          The playlist's public and unlisted videos are added to the end of your video list, in playlist order.
          Private and deleted videos, and videos already in the list, are left out. You can still edit the list afterwards.
        </p>
        <div className="field">
          <label htmlFor="playlist-import-url">Playlist link or id</label>
          <input
            ref={playlistRef}
            id="playlist-import-url"
            className="input"
            value={playlist}
            maxLength={PLAYLIST_IMPORT_LIMITS.playlistMaxLength}
            onChange={(event) => setPlaylist(event.currentTarget.value)}
            placeholder="https://www.youtube.com/playlist?list=PL…"
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            aria-invalid={problem?.field === 'playlist' || undefined}
            aria-describedby={problem?.field === 'playlist' ? 'playlist-import-problem' : undefined}
            data-autofocus
          />
        </div>
        <div className="field">
          <label htmlFor="playlist-import-key">YouTube Data API key</label>
          <input
            ref={keyRef}
            id="playlist-import-key"
            className="input"
            type="password"
            value={apiKey}
            maxLength={PLAYLIST_IMPORT_LIMITS.youtubeApiKeyMaxLength}
            onChange={(event) => setApiKey(event.currentTarget.value)}
            placeholder="AIza…"
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            aria-invalid={problem?.field === 'key' || undefined}
            aria-describedby={problem?.field === 'key' ? 'playlist-import-problem playlist-import-key-note' : 'playlist-import-key-note'}
          />
          <span id="playlist-import-key-note" className="builder-playlist-note">
            Your own key, sent once with this import and never stored. Each page of 50 videos costs 1 unit of its
            daily quota (10 000 by default). <a href="/guide#import-a-youtube-playlist" target="_blank" rel="noopener noreferrer">How to get a key<span className="visually-hidden"> (opens in a new tab)</span></a>
          </span>
        </div>
        {busy && (
          <div className="builder-playlist-status">
            <Spinner size={18} label="Importing" />
            <span>Reading the playlist from YouTube… a long playlist takes up to half a minute.</span>
          </div>
        )}
        {problem && (
          <div id="playlist-import-problem" className="form-error builder-playlist-problem" role="alert">
            {problem.message}
          </div>
        )}
        {summary && (
          <div className="builder-playlist-summary" role="status">
            {summary.map((line) => <p key={line}>{line}</p>)}
          </div>
        )}
        <div className="builder-publish-dialog__actions">
          <button type="button" className="btn" onClick={close}>
            {summary ? 'Done' : 'Cancel'}
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Importing…' : summary ? 'Import another' : 'Import'}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  )
}
