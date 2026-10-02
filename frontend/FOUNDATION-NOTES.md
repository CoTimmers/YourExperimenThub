# Frontend foundation — reference for page authors

Everything below already exists. Import and use it; do **not** re-implement
clients, contexts, or shared components, and never call `fetch` directly.

## Pages App.tsx expects (default exports, exact file names)

`src/pages/RoleLandingPage.tsx` (`/`) · `HomePage.tsx` (`/browse`) · `WatchPage.tsx` (`/watch/:id`) ·
`SearchPage.tsx` (`/search?q=`) · `ChannelPage.tsx` (`/channel/:handle`) ·
`UploadPage.tsx` (`/upload`) · `StudioPage.tsx` (`/studio`) ·
`LoginPage.tsx` (`/login`) · `RegisterPage.tsx` (`/register`) ·
`SubscriptionsPage.tsx` (`/subscriptions`) · `HistoryPage.tsx` (`/history`) ·
`LikedPage.tsx` (`/liked`) ·
`PrivacyPage.tsx` (`/privacy`, every visitor, `?lang=`) · `AccountSettingsPage.tsx`
(`/account`, signed in: contact consent, data download, deletion) ·
`AccountDeletedPage.tsx` (`/account/deleted`)

- Each file `export default`s its component. They are lazy-loaded; `<Suspense>`
  already wraps the router outlet in `Layout` — no per-page Suspense needed.
- App.tsx is a **data router** (`createBrowserRouter` + `RouterProvider`), so
  pages may block navigation with `useBlocker` (the experiment builder's
  unsaved-changes guard). Page tests that use `useBlocker` render with
  `createMemoryRouter` + `RouterProvider`; the others keep `MemoryRouter`.
- `/subscriptions /history /liked` are wrapped in `RequireAuth`; `/upload` and
  `/studio` exist only where the server accepts uploads (`UploadsGate`, public
  `GET /capabilities` → `videoUploads`; otherwise a page says uploads are
  disabled) and are researcher-only (`RoleGate`). Both redirect anonymous users to
  `lib/loginRedirect.ts` `loginPathFor()` = `/login?role&from=<pathname+search>`
  (+ the page's `?lang=`), with `state.from` too. LoginPage/RegisterPage follow
  `from` only through `lib/safeRedirect.ts` (`isLocalPath`, `redirectTarget`):
  never build a redirect from `from`/`next` values without it.
- 404 is an inline `NotFound` in App.tsx — nothing to build.

## src/api/client.ts

```ts
api.get<T>(path, options?)            // path is relative to /api/v1, e.g. '/videos'
api.download(path, fallbackName)      // authenticated GET of a streamed attachment → { blob, filename }
api.post<T>(path, body?, options?)
api.patch<T>(path, body?, options?)
api.put<T>(path, body?, options?)
api.del<T = void>(path, options?, body?)  // a JSON body only where the contract asks (DELETE /account)
api.upload<T>(path, formData, onProgress?, options?)  // onProgress(percent: 0–100 int)
// options = { signal?: AbortSignal; keepalive?: boolean } — aborted calls reject with ApiError(0, 'ABORTED');
// keepalive issues fetch(…, { keepalive: true }) at once (single attempt, no 401 refresh) for pages going away

class ApiError extends Error { status: number; code: string; message: string; retryAfterSeconds?: number }
qs(params)            // '?a=1&b=2' from defined/non-empty values, else ''
apiPath`/channels/${handle}`   // encodes every interpolated path segment — always use it
getAccessToken() / hasSession() / startSession(token) / endSession()
refreshSession() / ensureSession()
```

- The access token lives **in memory only**. The refresh token is an HttpOnly
  cookie (`yeh_refresh`, path `/api/v1/auth`) that JavaScript never sees;
  `/auth/refresh` and `/auth/logout` are sent with `X-YEH-Session: 1`.
- Startup: every `api.*` call first awaits `ensureSession()`, which runs one
  refresh when this browser has a session hint (`yeh.session`, not a
  credential), so a reload restores the session before the first request.
- 401 on an authed call → single-flight refresh → retry once. Refreshes are
  serialized across tabs with the Web Lock `yeh-auth-refresh` (a tab that
  waited reuses the token another tab obtained); tabs share tokens and logout
  over `BroadcastChannel('yeh-auth')` (storage-event fallback `yeh.authPing`,
  never a token). Only a 401 from `/auth/refresh` ends the session.
- Window events: `'auth:logout'` (session ended here or in another tab) and
  `'auth:session'` (a session appeared from another tab). AuthContext listens
  to both — pages don't need to.
- All failures throw `ApiError` surfacing the contract's
  `{ error: { code, message } }`. Typical codes to branch on: `VALIDATION`
  (400), `UNAUTHORIZED` (401), `FORBIDDEN` (403), `NOT_FOUND` (404),
  `CONFLICT` / `CODE_TAKEN` / `EXPERIMENT_LOCKED` / `SYNTHETIC_RESULTS_EXIST`
  (409), `QUOTA_EXCEEDED` (413), `RATE_LIMITED` (429).

## src/api/endpoints.ts (use these, not raw api.*)

Wrapped single objects are **unwrapped** for you (`{ video }` → `VideoFull`).
Lists return `Page<T> = { items: T[]; nextCursor: string | null }` — pass
`nextCursor` back verbatim as `cursor`; never parse it.

```ts
// Server capabilities (public; lib/usePlatformCapabilities.ts caches it per page load)
getPlatformCapabilities(options?): Promise<PlatformCapabilities>  // { videoUploads, privacy: { operatorName, contactEmail, policyUrl, backupRetentionDays, logRetentionDays } }

// Account (lib/accountContract.ts)
updateAccount({ contactAgain }): Promise<User>                  // participants; a withdrawal reaches every joined study
downloadPersonalData(options?): Promise<DownloadedFile>         // GET /account/export
getAccountDeletionPreview(options?): Promise<AccountDeletionPreview>
deleteAccount({ password, choice? }): Promise<'deleted' | 'pending'>   // 403 INVALID_PASSWORD; then /account/deleted ends the session

// Auth (login/register start the in-memory session; logout ends it everywhere)
getRegistrationOptions(options?): Promise<RegistrationOptions>   // { researcherSignup: 'open' | 'code' | 'closed' }
register({ email, password, accountType, privacyNoticeAcknowledged: true, contactAgain? | handle, displayName, researcherSignupCode? }): Promise<AuthResponse>
login({ email, password }): Promise<AuthResponse>                 // AuthResponse = { user, accessToken }
logout(): Promise<void>
changePassword({ currentPassword, newPassword }): Promise<AuthResponse>
me(): Promise<User>

// Feed / search / videos
getFeed({ sort?, cursor?, limit? }?): Promise<Page<VideoCard>>          // sort: 'latest' | 'popular'
search({ q, sort?, cursor?, limit? }): Promise<Page<VideoCard>>         // sort: 'relevance' | 'date' | 'views'
getVideo(id): Promise<VideoFull>                                        // 404 for private/missing
getRelated(id): Promise<VideoCard[]>                                    // max 20
uploadVideo({ file, title, description?, tags?, visibility? }, onProgress?): Promise<VideoFull>
  // tags = ONE comma-separated string ("a,b,c"), ≤10 tags, each ≤30 chars
updateVideo(id, { title?, description?, tags?, visibility? }): Promise<VideoFull>
deleteVideo(id): Promise<void>
postView(id): Promise<{ counted }> // fire on watch (outside studies); when authed it also writes history
setReaction(id, 'like' | 'dislike' | 'none'): Promise<ReactionResult>

// Comments
getComments(videoId, { sort?, cursor?, limit? }?): Promise<Page<Comment>>  // sort: 'top' | 'new'
getReplies(commentId, { cursor?, limit? }?): Promise<Page<Comment>>        // oldest first
postComment(videoId, { text, parentId? }): Promise<Comment>                // parentId = top-level comment only
editComment(id, text): Promise<Comment>
deleteComment(id): Promise<void>                                           // author or video owner
likeComment(id, liked: boolean): Promise<CommentLikeResult>

// Channels
getChannel(handle): Promise<Channel>                 // handle WITHOUT the leading '@'
getChannelVideos(handle, { cursor?, limit? }?): Promise<Page<VideoCard>>
updateMyChannel({ displayName?, description? }): Promise<Channel>

// Subscriptions & library (all auth-required)
setSubscription(handle, subscribed: boolean): Promise<SubscriptionResult>
getSubscriptions({ cursor?, limit? }?): Promise<Page<ChannelCard>>
getSubscriptionsFeed({ cursor?, limit? }?): Promise<Page<VideoCard>>
getHistory({ cursor?, limit? }?): Promise<Page<HistoryItem>>   // items carry watchedAt
clearHistory(): Promise<void>
getLiked({ cursor?, limit? }?): Promise<Page<VideoCard>>
getMine({ cursor?, limit? }?): Promise<Page<VideoStudio>>      // studio shape, all visibilities
```

## src/api/types.ts

`User` (own profile, has email) · `ChannelRef` `{id, handle, displayName,
avatarColor}` (also the comment `author` shape) · `Channel` (page shape:
+description, subscriberCount, videoCount, isSubscribed, createdAt) ·
`ChannelCard` (ChannelRef + subscriberCount) · `VideoCard` · `VideoFull`
(+description, tags[], likeCount, dislikeCount, commentCount, visibility,
streamUrl, myReaction, channel: WatchChannel) · `VideoStudio` (card fields +
counters + visibility, no channel) · `HistoryItem` (VideoCard + watchedAt) ·
`Comment` · `Page<T>` · unions `Visibility`, `Reaction`, `FeedSort`,
`SearchSort`, `CommentSort` · results `AuthResponse`, `ReactionResult`,
`SubscriptionResult`, `CommentLikeResult`.

Notes: `thumbnailUrl` may be `null` (render a placeholder — VideoCard already
does). `streamUrl`/`thumbnailUrl` are server-minted paths (private ones carry
`?t=` media tokens) — use them verbatim, never build `/media/...` URLs by hand.
On a 401/403 from a media URL, refetch `getVideo(id)` to re-mint.

## src/context/AuthContext.tsx

```ts
const { user, ready, login, register, logout, refreshUser, updateUser, forgetDeletedAccount } = useAuth()
// user: User | null      ready: boolean (startup refresh + /auth/me settled)
// login(email, password): Promise<User>
// register(RegisterInput): Promise<User>   (the contact consent goes to the server; nothing is kept in the browser)
// logout(): Promise<boolean>     refreshUser(): Promise<void>
// updateUser(user): adopt the own shape a request returned (PATCH /account)
// forgetDeletedAccount(): after DELETE /account — purges every research key (queued answers too) and ends the session;
//   AccountDeletedPage calls it once shown (navigate there with state { accountDeleted: true }): ending the session on
//   the signed-in page itself would let its RequireAuth redirect to /login while the navigation is still pending
```

`AuthProvider` is wired in main.tsx. Auth errors from login/register throw
`ApiError` — catch and show `err.message`.

## src/components/

```tsx
<Layout />                       // used by App.tsx only (navbar + sidebar + outlet)
<VideoCard video={VideoCard} variant?='grid'|'row' experimentCode? rank? slateId? preview? />
  // 'row' for related/compact lists; with experimentCode it is a study card: no channel links,
  // counts in the study language, and { studySlate: { slateId, rank } } in the link's navigation state
<VideoCardSkeleton />            // named export from VideoCard.tsx
<VideoGrid videos={VideoCard[]} loading? hasMore? loadMore? skeletonCount? />
  // handles skeletons + infinite scroll (IntersectionObserver sentinel);
  // append pages yourself: loadMore -> fetch(nextCursor) -> setVideos(prev.concat(items))
<Avatar name={string} color?={string|null} size?={number /* px, default 32 */} />
<SubscribeButton handle={string} isSubscribed={boolean}
                 onChange?={(subscribed, subscriberCount) => void} />
  // optimistic; redirects anon to /login; renders null on your own channel
<EmptyState title={string} message?={string} icon?={ReactNode} action?={ReactNode} />
<Spinner size?={number} label?={string /* accessible name, default "Loading" */} />
```

## src/lib/format.ts

```ts
formatViews(1234)      // '1.2K'  (number only — add 'views' yourself)
formatSubs(1234)       // '1.2K subscribers' (word included)
timeAgo(iso)           // '3 weeks ago' / 'just now'
formatDuration(3723)   // '1:02:03'   (754 -> '12:34', 0 -> '0:00')
```

## CSS utility classes (index.css — prefer these over new CSS)

- Buttons: `.btn`, `.btn-primary`, `.btn-ghost`, `.btn-danger`, `.icon-btn`
- Forms: `.input` (works on textarea/select), `.field` (label+input column),
  `.form-error`
- Chips: `.chip`, `.chip.active`, `.chip-row` (sort/filter rows)
- Loading: `.skeleton` (shimmer — size via inline style), `.spinner`,
  `.page-fallback` (centered spinner block)
- Layout helpers: `.card` (raised panel), `.page-narrow` (440px auth forms),
  `.muted` (secondary text)
- Menus: `.menu-anchor` > `.menu` > `.menu__header` / `.menu__item`
- Theme vars: `--bg --bg-raised --bg-hover --bg-input --text --text-2 --accent
  --chip --border --link --danger --radius`

Dark theme only; base font 14px Roboto stack; responsive breakpoints at
1100px (sidebar → icon rail) and 640px (sidebar hidden, grid → 1 column).

## Researcher-page helpers

- `lib/polling.ts` — `usePolling(active, restartKey, { intervalMs, run(signal), onResult, onError? })`:
  sequential (never overlapping), paused in a hidden tab, exponential back-off
  with jitter after failures (Retry-After honoured), stops on permanent 4xx.
  Use it for every poller instead of `setInterval`.
- `lib/motion.ts` — `scrollIntoViewRespectingMotion(el)`: scripted smooth
  scrolling that becomes instant under `prefers-reduced-motion` (the global
  CSS rule cannot reach JavaScript scrolling).

## Conventions

- Search pages read `?q=` — the navbar already navigates to
  `/search?q=<encoded>` and keeps its box in sync.
- Escape nothing manually; React escaping only, no `dangerouslySetInnerHTML`.
- No new dependencies. Icons are inline SVG (stroke="currentColor", 24×24).
- Dev server proxies `/api` and `/media` to `http://localhost:3001`
  (vite.config.ts) — all URLs stay relative.
