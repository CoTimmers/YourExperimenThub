import { useId } from 'react'

const CHOICE_CSS = `
.choice-group { display: grid; gap: 8px; min-width: 0; margin: 0; padding: 0; border: 0; }
.choice-group__legend { padding: 0; color: var(--text-2); font-size: 12px; font-weight: 600; }
.choice-group__hint { margin: 0; color: var(--text-2); font-size: 12px; }
.choice-group__options { display: flex; gap: 6px; flex-wrap: wrap; }
.choice-group__option { position: relative; display: inline-flex; }
.choice-group__input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
.choice-group__face { display: inline-flex; align-items: center; justify-content: center; min-width: 38px; min-height: 36px; padding: 0 14px; border: 1px solid var(--border); border-radius: 18px; background: var(--chip); color: var(--text); font-size: 14px; font-weight: 500; transition: background 0.15s ease; }
.choice-group__input:hover + .choice-group__face { background: var(--bg-hover); }
.choice-group__input:checked + .choice-group__face { border-color: var(--accent); background: var(--accent); color: #fff; }
.choice-group__input:focus-visible + .choice-group__face { outline: 2px solid var(--link); outline-offset: 2px; }
.choice-group__input:disabled { cursor: not-allowed; }
.choice-group__input:disabled + .choice-group__face { opacity: 0.55; }
`

export interface ChoiceOption<T extends string | number> {
  value: T
  /** Visible text. */
  label: string
  /** What a screen reader announces instead of the visible text (e.g. "3 out of 5"). */
  accessibleLabel?: string
}

/**
 * A single-choice question (rating scale, relevant / not relevant) as a native
 * radio group: a fieldset with its legend, arrow keys move the choice, Tab
 * leaves the group, the focus ring is visible on the styled face, and screen
 * readers announce the legend, the option and the checked state.
 */
export default function ChoiceGroup<T extends string | number>({
  legend,
  hint,
  options,
  value,
  onChange,
  onBlur,
  disabled = false,
}: {
  legend: string
  hint?: string
  options: ReadonlyArray<ChoiceOption<T>>
  value: T | undefined
  onChange: (value: T) => void
  /** Focus left the group (commit a pending choice now). */
  onBlur?: () => void
  disabled?: boolean
}) {
  const name = useId()
  const hintId = `${name}-hint`
  return (
    <fieldset
      className="choice-group"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onBlur?.()
      }}
    >
      <style>{CHOICE_CSS}</style>
      <legend className="choice-group__legend">{legend}</legend>
      {hint && <p id={hintId} className="choice-group__hint">{hint}</p>}
      <div className="choice-group__options">
        {options.map((option) => (
          <label className="choice-group__option" key={String(option.value)}>
            <input
              type="radio"
              className="choice-group__input"
              name={name}
              value={String(option.value)}
              checked={value === option.value}
              disabled={disabled}
              aria-label={option.accessibleLabel}
              aria-describedby={hint ? hintId : undefined}
              onChange={() => onChange(option.value)}
            />
            <span className="choice-group__face" aria-hidden={option.accessibleLabel ? true : undefined}>{option.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}
