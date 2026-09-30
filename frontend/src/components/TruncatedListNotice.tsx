import { isTruncatedList } from '../api/endpoints.ts'

/** A visible note when a `listAll…` result stopped at its page cap (the server has more). */
export default function TruncatedListNotice({ list, what }: { list: readonly unknown[] | null | undefined; what: string }) {
  if (!isTruncatedList(list)) return null
  return (
    <p className="muted" role="status">
      This list is incomplete: only the first {list?.length.toLocaleString()} {what} are shown. Narrow the list or try again later.
    </p>
  )
}
