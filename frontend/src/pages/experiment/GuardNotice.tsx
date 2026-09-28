export default function GuardNotice({ notice }: { notice: string | null }) {
  if (!notice) return null
  return <div className="form-error" role="alert" style={{ marginTop: 10 }}>{notice}</div>
}
