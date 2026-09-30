export default function ToggleOption({
  checked,
  title,
  hint,
  onChange,
  disabled = false,
}: {
  checked: boolean
  title: string
  hint: string
  onChange: (checked: boolean) => void
  disabled?: boolean
}) {
  return (
    <label className="builder-option">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.currentTarget.checked)} />
      <span>
        <strong>{title}</strong>
        <span>{hint}</span>
      </span>
    </label>
  )
}
