interface PythonMethodDetail {
  id: string
  label: string
  hint: string
  rule: string
  data: string
  tradeoff: string
  python: string
}

export default function PythonMethodOption({
  method,
  checked,
  order,
  onChange,
}: {
  method: PythonMethodDetail
  checked: boolean
  order: number | null
  onChange: (checked: boolean) => void
}) {
  return (
    <div className={`builder-filter-option${checked ? ' selected' : ''}`}>
      <label className="builder-option">
        <input type="checkbox" checked={checked} onChange={(event) => onChange(event.currentTarget.checked)} />
        <span>
          <strong>
            {method.label}
            {order !== null && <span className="builder-filter-order">#{order}</span>}
          </strong>
          <span>{method.hint}</span>
        </span>
      </label>
      <details>
        <summary>How it works</summary>
        <dl>
          <div><dt>Rule</dt><dd>{method.rule}</dd></div>
          <div><dt>Uses</dt><dd>{method.data}</dd></div>
          <div><dt>Trade-off</dt><dd>{method.tradeoff}</dd></div>
        </dl>
        <div className="builder-filter-python">
          <strong>Python implementation used by the service</strong>
          <pre><code>{method.python}</code></pre>
        </div>
      </details>
    </div>
  )
}
