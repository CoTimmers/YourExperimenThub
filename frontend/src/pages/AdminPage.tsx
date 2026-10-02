import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  archiveAdminStudy,
  confirmAdminUserEmail,
  deleteAdminUser,
  listAdminStudies,
  listAdminUsers,
  listAdminVideos,
  removeAdminVideo,
  sendAdminPasswordReset,
  suspendAdminUser,
  unsuspendAdminUser,
  type AdminStudy,
  type AdminUser,
  type AdminVideo,
} from '../api/admin.ts'
import { ApiError } from '../api/client.ts'
import type { Page } from '../api/types.ts'
import Spinner from '../components/Spinner.tsx'
import { useAuth } from '../context/useAuth.ts'
import { useModalFocus } from '../lib/modalFocus.ts'

/*
 * Administration (API-CONTRACT.md "Administration"), for the platform's
 * administrators only (the route answers "Page not found" to everyone else):
 * accounts, videos and studies, each searchable and paged, with the few
 * actions an operator needs. Destructive actions ask first. English only
 * (operator-facing); every action is logged by the server.
 */

const TABS = [
  { id: 'users', label: 'Users' },
  { id: 'videos', label: 'Videos' },
  { id: 'studies', label: 'Studies' },
] as const
type TabId = (typeof TABS)[number]['id']

const PAGE_SIZE = 25

function errorText(error: unknown): string {
  if (error instanceof ApiError) return error.message
  return 'Something went wrong. Please try again.'
}

function formatDate(iso: string | null): string {
  if (!iso) return ''
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/* ---------- confirmation dialog ---------- */

interface Confirmation {
  title: string
  message: ReactNode
  confirmLabel: string
  /** Runs the action; resolves to the notice shown after it, rejects with the error shown in the dialog. */
  run: () => Promise<string>
}

function ConfirmDialog({ confirmation, onClose, onDone }: { confirmation: Confirmation; onClose: () => void; onDone: (notice: string) => void }) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const close = useCallback(() => {
    if (!busy) onClose()
  }, [busy, onClose])
  useModalFocus(dialogRef, { open: true, onClose: close })

  async function confirm() {
    setBusy(true)
    setError(null)
    try {
      onDone(await confirmation.run())
    } catch (err) {
      setError(errorText(err))
      setBusy(false)
    }
  }

  return (
    <div className="admin-backdrop" role="presentation" onMouseDown={close}>
      <div
        ref={dialogRef}
        className="admin-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="admin-confirm-title"
        aria-describedby="admin-confirm-message"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2 id="admin-confirm-title">{confirmation.title}</h2>
        <div id="admin-confirm-message" className="admin-dialog__message">{confirmation.message}</div>
        {error && <div className="form-error" role="alert">{error}</div>}
        <div className="admin-dialog__actions">
          <button type="button" className="btn" data-autofocus onClick={close} disabled={busy}>Cancel</button>
          <button type="button" className="btn btn-danger" onClick={() => void confirm()} disabled={busy}>
            {busy ? 'Working…' : confirmation.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}

/* ---------- a searchable, paged list ---------- */

function useAdminList<T extends { id: string }>(load: (params: { q: string; cursor: string | null; limit: number }) => Promise<Page<T>>, query: string) {
  const [items, setItems] = useState<T[] | null>(null)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    setItems(null)
    setError(null)
    load({ q: query, cursor: null, limit: PAGE_SIZE }).then(
      (page) => {
        if (cancelled) return
        setItems(page.items)
        setNextCursor(page.nextCursor)
      },
      (err: unknown) => {
        if (!cancelled) setError(errorText(err))
      },
    )
    return () => {
      cancelled = true
    }
  }, [attempt, load, query])

  const loadMore = useCallback(async () => {
    if (!nextCursor) return
    setLoadingMore(true)
    try {
      const page = await load({ q: query, cursor: nextCursor, limit: PAGE_SIZE })
      setItems((current) => {
        const known = new Set((current ?? []).map((item) => item.id))
        return [...(current ?? []), ...page.items.filter((item) => !known.has(item.id))]
      })
      setNextCursor(page.nextCursor)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setLoadingMore(false)
    }
  }, [load, nextCursor, query])

  const replace = useCallback((item: T) => setItems((current) => current?.map((row) => (row.id === item.id ? item : row)) ?? current), [])
  const remove = useCallback((id: string) => setItems((current) => current?.filter((row) => row.id !== id) ?? current), [])
  const reload = useCallback(() => setAttempt((value) => value + 1), [])
  return { items, nextCursor, error, loadingMore, loadMore, replace, remove, reload }
}

function ListFooter({ list }: { list: { items: unknown[] | null; nextCursor: string | null; error: string | null; loadingMore: boolean; loadMore: () => Promise<void>; reload: () => void } }) {
  return (
    <>
      {list.error && (
        <div className="form-error admin-footer" role="alert">
          {list.error} <button type="button" className="btn btn-ghost" onClick={list.reload}>Reload</button>
        </div>
      )}
      {list.items && list.nextCursor && (
        <div className="admin-footer">
          <button type="button" className="btn" onClick={() => void list.loadMore()} disabled={list.loadingMore}>
            {list.loadingMore ? 'Loading…' : 'Load more'}
          </button>
        </div>
      )}
    </>
  )
}

function SearchForm({ label, placeholder, onSearch }: { label: string; placeholder: string; onSearch: (query: string) => void }) {
  const [value, setValue] = useState('')
  function submit(event: FormEvent) {
    event.preventDefault()
    onSearch(value.trim())
  }
  return (
    <form className="admin-search" role="search" onSubmit={submit}>
      <label className="visually-hidden" htmlFor="admin-search">{label}</label>
      <input
        id="admin-search"
        className="input"
        type="search"
        value={value}
        maxLength={100}
        placeholder={placeholder}
        onChange={(event) => setValue(event.currentTarget.value)}
      />
      <button type="submit" className="btn">Search</button>
    </form>
  )
}

function TableState({ items, columns, empty }: { items: unknown[] | null; columns: number; empty: string }) {
  if (items === null) {
    return <tr><td colSpan={columns}><Spinner size={24} label="Loading" /></td></tr>
  }
  if (items.length === 0) return <tr><td colSpan={columns} className="muted">{empty}</td></tr>
  return null
}

/* ---------- tabs ---------- */

interface TabProps {
  ask: (confirmation: Confirmation) => void
  notify: (notice: string) => void
}

function UsersTab({ ask, notify }: TabProps) {
  const { user: me } = useAuth()
  const [query, setQuery] = useState('')
  const list = useAdminList(listAdminUsers, query)

  async function act(run: () => Promise<AdminUser>, notice: string) {
    try {
      list.replace(await run())
      notify(notice)
    } catch (err) {
      notify(errorText(err))
    }
  }

  return (
    <>
      <SearchForm label="Search accounts by email or handle" placeholder="Email address or handle" onSearch={setQuery} />
      <div className="admin-table-wrap">
        <table className="admin-table">
          <thead>
            <tr>
              <th>Account</th>
              <th>Type</th>
              <th>Status</th>
              <th>Created</th>
              <th className="admin-num">Studies</th>
              <th className="admin-num">Videos</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            <TableState items={list.items} columns={7} empty={query ? 'No account matches this search.' : 'No accounts.'} />
            {list.items?.map((account) => {
              const self = account.id === me?.id
              return (
                <tr key={account.id}>
                  <td>
                    <div className="admin-strong">{account.email}</div>
                    <div className="muted">@{account.handle}{account.isAdmin ? ' · administrator' : ''}{self ? ' · you' : ''}</div>
                  </td>
                  <td>{account.accountType}</td>
                  <td>
                    {account.suspendedAt
                      ? <span className="admin-flag admin-flag--danger">Suspended {formatDate(account.suspendedAt)}</span>
                      : account.emailVerified ? 'Confirmed' : <span className="admin-flag">Not confirmed</span>}
                  </td>
                  <td className="admin-nowrap">{formatDate(account.createdAt)}</td>
                  <td className="admin-num">{account.studies}</td>
                  <td className="admin-num">{account.videos}</td>
                  <td>
                    <div className="admin-actions">
                      {account.suspendedAt ? (
                        <button type="button" className="btn btn-ghost" onClick={() => void act(() => unsuspendAdminUser(account.id), `${account.email} can sign in again.`)}>
                          Unsuspend
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-ghost"
                          disabled={self}
                          title={self ? 'You cannot suspend your own account' : undefined}
                          onClick={() => ask({
                            title: 'Suspend this account?',
                            message: (
                              <>
                                <p><strong>{account.email}</strong> is signed out everywhere and cannot sign in until you unsuspend the account.</p>
                                <p className="muted">Its videos and studies stay as they are: remove or archive them separately if needed.</p>
                              </>
                            ),
                            confirmLabel: 'Suspend',
                            run: async () => {
                              list.replace(await suspendAdminUser(account.id))
                              return `${account.email} is suspended.`
                            },
                          })}
                        >
                          Suspend
                        </button>
                      )}
                      {!account.emailVerified && (
                        <button type="button" className="btn btn-ghost" onClick={() => void act(() => confirmAdminUserEmail(account.id), `The address of ${account.email} is now confirmed.`)}>
                          Confirm email
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-ghost"
                        onClick={() => {
                          sendAdminPasswordReset(account.id).then(
                            () => notify(`A password reset link was sent to ${account.email}.`),
                            (err: unknown) => notify(errorText(err)),
                          )
                        }}
                      >
                        Send reset link
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost admin-danger"
                        disabled={self}
                        title={self ? 'You cannot delete your own account here' : undefined}
                        onClick={() => ask({
                          title: 'Delete this account?',
                          message: (
                            <>
                              <p><strong>{account.email}</strong> and everything it owns are deleted for good: {account.studies} {account.studies === 1 ? 'study' : 'studies'} with all their data, {account.videos} {account.videos === 1 ? 'video' : 'videos'}, comments and other activity.</p>
                              <p className="muted">A participant&rsquo;s answers in other researchers&rsquo; studies are withdrawn. This cannot be undone.</p>
                            </>
                          ),
                          confirmLabel: 'Delete account',
                          run: async () => {
                            const outcome = await deleteAdminUser(account.id)
                            list.remove(account.id)
                            return outcome === 'deleted'
                              ? `${account.email} was deleted.`
                              : `${account.email} can no longer sign in; its data is being removed in the background.`
                          },
                        })}
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <ListFooter list={list} />
    </>
  )
}

function VideosTab({ ask }: TabProps) {
  const [query, setQuery] = useState('')
  const list = useAdminList(listAdminVideos, query)
  return (
    <>
      <SearchForm label="Search videos by title or channel handle" placeholder="Title or channel handle" onSearch={setQuery} />
      <div className="admin-table-wrap">
        <table className="admin-table">
          <thead>
            <tr>
              <th>Video</th>
              <th>Channel</th>
              <th>Visibility</th>
              <th>Uploaded</th>
              <th className="admin-num">Size</th>
              <th className="admin-num">Views</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            <TableState items={list.items} columns={7} empty={query ? 'No video matches this search.' : 'No videos.'} />
            {list.items?.map((video: AdminVideo) => (
              <tr key={video.id}>
                <td>
                  <Link to={`/watch/${video.id}`} className="admin-strong">{video.title}</Link>
                  <div className="muted admin-id">{video.id}</div>
                </td>
                <td>@{video.owner.handle}</td>
                <td>{video.visibility}</td>
                <td className="admin-nowrap">{formatDate(video.createdAt)}</td>
                <td className="admin-num">{formatBytes(video.fileSize)}</td>
                <td className="admin-num">{video.viewCount}</td>
                <td>
                  <div className="admin-actions">
                    <button
                      type="button"
                      className="btn btn-ghost admin-danger"
                      onClick={() => ask({
                        title: 'Remove this video?',
                        message: (
                          <>
                            <p>&ldquo;<strong>{video.title}</strong>&rdquo; by @{video.owner.handle} is deleted with its media file, comments, likes and views.</p>
                            <p className="muted">Studies that use it keep a row for it, without its details, and stop playing it. This cannot be undone.</p>
                          </>
                        ),
                        confirmLabel: 'Remove video',
                        run: async () => {
                          await removeAdminVideo(video.id)
                          list.remove(video.id)
                          return `“${video.title}” was removed.`
                        },
                      })}
                    >
                      Remove
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ListFooter list={list} />
    </>
  )
}

function StudiesTab({ ask }: TabProps) {
  const [query, setQuery] = useState('')
  const list = useAdminList(listAdminStudies, query)
  return (
    <>
      <SearchForm label="Search studies by name, code or owner handle" placeholder="Name, study code or owner handle" onSearch={setQuery} />
      <div className="admin-table-wrap">
        <table className="admin-table">
          <thead>
            <tr>
              <th>Study</th>
              <th>Owner</th>
              <th>Status</th>
              <th>Created</th>
              <th className="admin-num">Participants</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            <TableState items={list.items} columns={6} empty={query ? 'No study matches this search.' : 'No studies.'} />
            {list.items?.map((study: AdminStudy) => (
              <tr key={study.id}>
                <td>
                  <div className="admin-strong">{study.name}</div>
                  <div className="muted admin-id">{study.code} · {study.participantMode}</div>
                </td>
                <td>@{study.owner.handle}</td>
                <td>{study.status}{study.shareData ? ' · shared dataset' : ''}</td>
                <td className="admin-nowrap">{formatDate(study.createdAt)}</td>
                <td className="admin-num">{study.participantCount}</td>
                <td>
                  <div className="admin-actions">
                    <button
                      type="button"
                      className="btn btn-ghost admin-danger"
                      disabled={study.status === 'archived' && !study.shareData}
                      onClick={() => ask({
                        title: 'Archive this study?',
                        message: (
                          <>
                            <p>&ldquo;<strong>{study.name}</strong>&rdquo; ({study.code}) stops accepting participants{study.shareData ? ' and is no longer a shared dataset' : ''}.</p>
                            <p className="muted">Its data stays; the owner can still read, export or delete it, and publish it again.</p>
                          </>
                        ),
                        confirmLabel: 'Archive study',
                        run: async () => {
                          list.replace(await archiveAdminStudy(study.id))
                          return `“${study.name}” is archived.`
                        },
                      })}
                    >
                      {study.status === 'archived' && !study.shareData ? 'Archived' : 'Archive'}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ListFooter list={list} />
    </>
  )
}

/* ---------- page ---------- */

export default function AdminPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const requested = searchParams.get('tab')
  const tab: TabId = TABS.some((item) => item.id === requested) ? requested as TabId : 'users'
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const closeConfirmation = useCallback(() => setConfirmation(null), [])

  function chooseTab(id: TabId) {
    setNotice(null)
    setSearchParams(id === 'users' ? {} : { tab: id }, { replace: true })
  }

  const tabProps: TabProps = { ask: setConfirmation, notify: setNotice }
  return (
    <div className="admin-wrap">
      <style>{ADMIN_CSS}</style>
      <h1 className="admin-title">Administration</h1>
      <p className="muted admin-intro">Accounts, videos and studies of this platform. Every action is recorded in the server log.</p>
      <div className="admin-tabs" role="tablist" aria-label="Administration sections">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            id={`admin-tab-${item.id}`}
            aria-selected={tab === item.id}
            aria-controls="admin-panel"
            className={`admin-tab${tab === item.id ? ' admin-tab--active' : ''}`}
            onClick={() => chooseTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className="admin-notice" role="status" aria-live="polite">{notice}</div>
      <div id="admin-panel" role="tabpanel" aria-labelledby={`admin-tab-${tab}`}>
        {tab === 'users' && <UsersTab key="users" {...tabProps} />}
        {tab === 'videos' && <VideosTab key="videos" {...tabProps} />}
        {tab === 'studies' && <StudiesTab key="studies" {...tabProps} />}
      </div>
      {confirmation && (
        <ConfirmDialog
          confirmation={confirmation}
          onClose={closeConfirmation}
          onDone={(message) => {
            setConfirmation(null)
            setNotice(message)
          }}
        />
      )}
    </div>
  )
}

const ADMIN_CSS = `
.admin-wrap { max-width: 1200px; margin: 0 auto; }
.admin-title { font-size: 24px; font-weight: 600; margin-bottom: 4px; }
.admin-intro { margin-bottom: 16px; }
.admin-tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--border); margin-bottom: 16px; }
.admin-tab { padding: 10px 16px; border: 0; border-bottom: 2px solid transparent; background: none; color: var(--text-2); font: inherit; font-weight: 500; cursor: pointer; }
.admin-tab:hover { color: var(--text); }
.admin-tab--active { color: var(--text); border-bottom-color: var(--text); }
.admin-notice { min-height: 22px; margin-bottom: 8px; color: var(--text-2); }
.admin-search { display: flex; gap: 8px; margin-bottom: 16px; max-width: 560px; }
.admin-search .input { flex: 1; }
.admin-table-wrap { overflow-x: auto; border: 1px solid var(--border); border-radius: var(--radius); }
.admin-table { width: 100%; min-width: 860px; border-collapse: collapse; }
.admin-table th {
  text-align: left; padding: 10px 14px; white-space: nowrap;
  font-size: 12px; font-weight: 500; text-transform: uppercase; letter-spacing: 0.4px;
  color: var(--text-2); border-bottom: 1px solid var(--border);
}
.admin-table td { padding: 10px 14px; border-bottom: 1px solid var(--border); vertical-align: top; }
.admin-table tbody tr:last-child td { border-bottom: none; }
th.admin-num, td.admin-num { text-align: right; font-variant-numeric: tabular-nums; }
.admin-nowrap { white-space: nowrap; }
.admin-strong { font-weight: 500; word-break: break-word; }
.admin-id { font-size: 12px; word-break: break-all; }
.admin-flag { font-size: 13px; color: var(--text-2); }
.admin-flag--danger { color: var(--danger); }
.admin-actions { display: flex; flex-wrap: wrap; gap: 4px; }
.admin-actions .btn { padding: 4px 10px; font-size: 13px; }
.admin-danger { color: var(--danger); }
.admin-footer { display: flex; justify-content: center; align-items: center; gap: 8px; margin-top: 16px; }
.admin-backdrop { position: fixed; inset: 0; z-index: 400; display: flex; align-items: center; justify-content: center; padding: 18px; background: rgba(0, 0, 0, .62); }
.admin-dialog { width: min(480px, 100%); padding: 22px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); box-shadow: 0 24px 60px rgba(0, 0, 0, .4); }
.admin-dialog h2 { margin-bottom: 8px; font-size: 20px; font-weight: 650; }
.admin-dialog__message { display: grid; gap: 8px; color: var(--text-2); line-height: 1.5; margin-bottom: 12px; }
.admin-dialog__actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin-top: 18px; }
`
