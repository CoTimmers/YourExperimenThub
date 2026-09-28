export default function ToggleOption({
  checked,
  title,
  hint,
  onChange,
}: {
  checked: boolean
  title: string
  hint: string
  onChange: (checked: boolean) => void
}) {
  return (
    <label className="builder-option">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.currentTarget.checked)} />
      <span>
        <strong>{title}</strong>
        <span>{hint}</span>
      </span>
    </label>
  )
}
