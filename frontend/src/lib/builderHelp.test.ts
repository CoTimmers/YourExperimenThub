import { describe, expect, it } from 'vitest'
import guide from '../../../docs/RESEARCHER-GUIDE.md?raw'
import { BUILDER_HELP, builderHelpHref, type BuilderHelpId } from './builderHelp'
import { markdownAnchors } from './markdown'

describe('the builder help registry', () => {
  it('links every entry to a heading of the researcher guide (the anchors the guide page renders)', () => {
    const anchors = markdownAnchors(guide)
    for (const [id, entry] of Object.entries(BUILDER_HELP)) {
      expect(anchors.has(entry.guideAnchor), `${id}: #${entry.guideAnchor} is not a heading of docs/RESEARCHER-GUIDE.md`).toBe(true)
    }
  })

  it('keeps each explanation short: a title and one or two sentences', () => {
    for (const [id, entry] of Object.entries(BUILDER_HELP)) {
      expect(entry.title.trim(), id).not.toBe('')
      const sentences = entry.summary.split(/(?<=[.!?…])\s+(?=[A-Z])/)
      expect(sentences.length, `${id}: ${entry.summary}`).toBeLessThanOrEqual(2)
      expect(entry.summary.length, id).toBeLessThanOrEqual(240)
    }
  })

  it('builds app links to the guide', () => {
    expect(builderHelpHref('consent' satisfies BuilderHelpId)).toBe('/guide#consent-and-data-protection')
  })
})
