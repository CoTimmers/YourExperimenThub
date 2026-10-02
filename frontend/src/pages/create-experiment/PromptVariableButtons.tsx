import {
  SYNTHETIC_PROMPT_VARIABLES,
  promptPlaceholder,
  validateSyntheticPromptTemplate,
  type SyntheticPromptKind,
} from '../../lib/syntheticPrompts.ts'

export default function PromptVariableButtons({
  kind,
  textareaId,
  value,
  onChange,
}: {
  kind: SyntheticPromptKind
  textareaId: string
  value: string
  onChange: (value: string) => void
}) {
  const templateErrors = validateSyntheticPromptTemplate(kind, value)

  function insertVariable(name: string) {
    const placeholder = promptPlaceholder(name)
    const textarea = document.getElementById(textareaId) as HTMLTextAreaElement | null
    const start = textarea?.selectionStart ?? value.length
    const end = textarea?.selectionEnd ?? start
    onChange(`${value.slice(0, start)}${placeholder}${value.slice(end)}`)
    window.requestAnimationFrame(() => {
      textarea?.focus()
      textarea?.setSelectionRange(start + placeholder.length, start + placeholder.length)
    })
  }

  return (
    <>
      <div className="builder-prompt-variables" aria-label={`${kind} prompt variables`}>
        {SYNTHETIC_PROMPT_VARIABLES[kind].map((variable) => (
          <button
            key={variable.name}
            type="button"
            className={`builder-prompt-variable${variable.required ? ' required' : ''}`}
            title={variable.description}
            onClick={() => insertVariable(variable.name)}
          >
            {promptPlaceholder(variable.name)}{variable.required ? ' *' : ''}
          </button>
        ))}
      </div>
      <div className="builder-prompt-help">
        Select a variable to insert it at the cursor. Variables marked * are required and are resolved at runtime without recursively interpreting their contents.
      </div>
      {templateErrors.length > 0 && (
        <div className="form-error" style={{ marginTop: 7 }} role="alert">
          {templateErrors.join(' ')}
        </div>
      )}
    </>
  )
}
