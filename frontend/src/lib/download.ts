/** Hands a Blob to the browser as a file download (object URL on a temporary anchor). */
export function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  // Revoke after the click has been dispatched; some browsers read the URL asynchronously.
  window.setTimeout(() => URL.revokeObjectURL(url), 0)
}

export function downloadText(filename: string, text: string, type: string): void {
  downloadBlob(filename, new Blob([text], { type }))
}
