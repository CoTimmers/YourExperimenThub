import HelpTip from '../../components/HelpTip.tsx'
import type { BuilderHelpId } from '../../lib/builderHelp.ts'

export default function ToggleOption({
  checked,
  title,
  hint,
  onChange,
  disabled = false,
  help,
}: {
  checked: boolean
  title: string
  hint: string
  onChange: (checked: boolean) => void
  disabled?: boolean
  /** A help tip beside the option (outside its label, so the checkbox keeps its own name). */
  help?: BuilderHelpId
}) {
  const option = (
    <label className="builder-option">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.currentTarget.checked)} />
      <span>
        <strong>{title}</strong>
        <span>{hint}</span>
      </span>
    </label>
  )
  if (!help) return option
  return (
    <div className="builder-option-help">
      {option}
      <HelpTip topic={help} />
    </div>
  )
}
