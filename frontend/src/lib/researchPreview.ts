export function isResearchPreviewMode(
  search: string,
  accountType: string | undefined,
  authenticationReady = true,
): boolean {
  const requested = new URLSearchParams(search).get('preview') === '1'
  return requested && (!authenticationReady || accountType === 'researcher')
}

export function withResearchPreview(url: string, preview: boolean): string {
  if (!preview) return url
  return `${url}${url.includes('?') ? '&' : '?'}preview=1`
}
