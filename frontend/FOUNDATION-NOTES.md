# Frontend foundation — reference for page authors

Everything below already exists. Import and use it; do **not** re-implement
clients, contexts, or shared components, and never call `fetch` directly.

## Pages App.tsx expects (default exports, exact file names)

`src/pages/HomePage.tsx` (`/`) · `WatchPage.tsx` (`/watch/:id`) ·
`SearchPage.tsx` (`/search?q=`) · `ChannelPage.tsx` (`/channel/:handle`) ·
`UploadPage.tsx` (`/upload`) · `StudioPage.tsx` (`/studio`) ·
`LoginPage.tsx` (`/login`) · `RegisterPage.tsx` (`/register`) ·
`SubscriptionsPage.tsx` (`/subscriptions`) · `HistoryPage.tsx` (`/history`) ·
`LikedPage.tsx` (`/liked`)

- Each file `export default`s its component. They are lazy-loaded; `<Suspense>`
  already wraps the router outlet in `Layout` — no per-page Suspense needed.
- `/upload /studio /subscriptions /history /liked` are already wrapped in
  `RequireAuth` (redirects anonymous users to `/login` with
  `state.from = pathname + search`). LoginPage should honor
  `location.state?.from` after a successful login.
- 404 is an inline `NotFound` in App.tsx — nothing to build.

## src/api/client.ts

```ts
api.get<T>(path)                      // path is relative to /api/v1, e.g. '/videos'
api.post<T>(path, body?)
api.patch<T>(path, body?)
api.put<T>(path, body?)
api.del<T = void>(path)
api.upload<T>(path, formData, onProgress?)  // onProgress(percent: 0–100 int)

class ApiError extends Error { status: number; code: string; message: string }
qs(params)            // '?a=1&b=2' from defined/non-empty values, else ''
getAccessToken() / getRefreshToken() / setTokens(a, r) / clearTokens() / hasTokens()
```

- Tokens live in localStorage (`accessToken`, `refreshToken`); Authorization
  header is attached automatically.
- 401 on an authed call → single-flight `/auth/refresh` → retry once. If
  refresh is rejected, tokens are cleared and a `'auth:logout'` window event
  fires (AuthContext already listens — you don't need to).
- All failures throw `ApiError` surfacing the contract's
  `{ error: { code, message } }`. Typical codes to branch on: `VALIDATION`
  (400), `UNAUTHORIZED` (401), `FORBIDDEN` (403), `NOT_FOUND` (404),
  `CONFLICT` (409), `QUOTA_EXCEEDED` (413), `RATE_LIMITED` (429).

## src/api/endpoints.ts (use these, not raw api.*)

Wrapped single objects are **unwrapped** for you (`{ video }` → `VideoFull`).
Lists return `Page<T> = { items: T[]; nextCursor: string | null }` — pass
`nextCursor` back verbatim as `cursor`; never parse it.

```ts
// Auth (login/register store tokens; logout clears them)
register({ email, password, handle, displayName }): Promise<AuthResponse>
login({ email, password }): Promise<AuthResponse>
logout(): Promise<void>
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
postView(id): Promise<void>       // fire on watch; when authed it also writes history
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
const { user, ready, login, register, logout, refreshUser } = useAuth()
// user: User | null      ready: boolean (initial /auth/me check settled)
// login(email, password): Promise<User>
// register({ email, password, handle, displayName }): Promise<User>
// logout(): Promise<void>        refreshUser(): Promise<void>
```

`AuthProvider` is wired in main.tsx. Auth errors from login/register throw
`ApiError` — catch and show `err.message`.

## src/components/

```tsx
<Layout />                       // used by App.tsx only (navbar + sidebar + outlet)
<VideoCard video={VideoCard} variant?='grid'|'row' />   // 'row' for related/compact lists
<VideoCardSkeleton />            // named export from VideoCard.tsx
<VideoGrid videos={VideoCard[]} loading? hasMore? loadMore? skeletonCount? />
  // handles skeletons + infinite scroll (IntersectionObserver sentinel);
  // append pages yourself: loadMore -> fetch(nextCursor) -> setVideos(prev.concat(items))
<Avatar name={string} color?={string|null} size?={number /* px, default 32 */} />
<SubscribeButton handle={string} isSubscribed={boolean}
                 onChange?={(subscribed, subscriberCount) => void} />
  // optimistic; redirects anon to /login; renders null on your own channel
<EmptyState title={string} message?={string} icon?={ReactNode} action?={ReactNode} />
<Spinner size?={number} />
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

## Conventions

- Search pages read `?q=` — the navbar already navigates to
  `/search?q=<encoded>` and keeps its box in sync.
- Escape nothing manually; React escaping only, no `dangerouslySetInnerHTML`.
- No new dependencies. Icons are inline SVG (stroke="currentColor", 24×24).
- Dev server proxies `/api` and `/media` to `http://localhost:3001`
  (vite.config.ts) — all URLs stay relative.
