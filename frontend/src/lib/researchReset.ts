/**
 * Fired (on `window`) when the research data of the signed-in account is
 * purged — logout, session end or account switch. Modules holding research
 * state in memory (study joins, owned-code cache, slates, preview arms)
 * subscribe once at load and forget it, so nothing of one participant is
 * visible to the next user of a shared computer.
 */
export const RESEARCH_RESET_EVENT = 'yeh:research-reset'

export function onResearchReset(listener: () => void): void {
  if (typeof window !== 'undefined') window.addEventListener(RESEARCH_RESET_EVENT, listener)
}
