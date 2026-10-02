import { useEffect, useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import {
  getPublishedAlgorithm,
  listAllPublishedAlgorithms,
  publishResearchAlgorithm,
  unpublishResearchAlgorithm,
  validateResearchPythonFilter,
  type ResearchPythonFilterSample,
} from '../../api/endpoints.ts'
import type { PublishedAlgorithmDetail, PublishedAlgorithmSnapshot, PublishedAlgorithmSummary } from '../../api/types.ts'
import { publishedAlgorithmSnapshot } from '../../lib/experiments/algorithms.ts'
import { sampleAlgorithmRows } from '../../lib/algorithmConfiguration.ts'
import { useEmailVerificationGate } from '../../lib/emailVerificationGate.ts'
import { validatePythonMethodStructure } from '../../lib/pythonFilter.ts'

export interface PublishedAlgorithmCatalogState {
  algorithmCatalog: PublishedAlgorithmSummary[]
  catalogDetails: Record<string, PublishedAlgorithmDetail>
  catalogExpandedId: string
  setCatalogExpandedId: Dispatch<SetStateAction<string>>
  catalogLoading: boolean
  catalogError: string | null
  catalogMessage: string | null
  publishingAlgorithm: boolean
  publishAcknowledged: boolean
  setPublishAcknowledged: Dispatch<SetStateAction<boolean>>
  /** Catalog family the researcher-defined algorithm publishes a new version into ('' for a new algorithm). */
  publishFamilyId: string
  setPublishFamilyId: Dispatch<SetStateAction<string>>
  customAlgorithmDescription: string
  setCustomAlgorithmDescription: Dispatch<SetStateAction<string>>
  inspectPublishedAlgorithm: (summary: PublishedAlgorithmSummary) => Promise<PublishedAlgorithmDetail | null>
  togglePublishedAlgorithm: (summary: PublishedAlgorithmSummary, checked: boolean) => Promise<void>
  publishCustomAlgorithmVersion: () => Promise<void>
  prepareNewPublishedVersion: (summary: PublishedAlgorithmSummary) => Promise<void>
  unpublishAlgorithm: (summary: PublishedAlgorithmSummary) => Promise<void>
}

/**
 * The published-algorithm catalog of the recommender step: listing, lazy
 * detail loading, pinning snapshots as experiment arms, and publishing the
 * researcher-defined algorithm as a new immutable version.
 */
export function usePublishedAlgorithmCatalog({
  setPublishedAlgorithms,
  customAlgorithmEnabled,
  customAlgorithmName,
  customAlgorithmCode,
  onAdoptAlgorithm,
}: {
  setPublishedAlgorithms: Dispatch<SetStateAction<PublishedAlgorithmSnapshot[]>>
  customAlgorithmEnabled: boolean
  customAlgorithmName: string
  customAlgorithmCode: string
  /** Loads a catalog version into the researcher-defined algorithm editor. */
  onAdoptAlgorithm: (detail: PublishedAlgorithmDetail) => void
}): PublishedAlgorithmCatalogState {
  const [algorithmCatalog, setAlgorithmCatalog] = useState<PublishedAlgorithmSummary[]>([])
  const [catalogDetails, setCatalogDetails] = useState<Record<string, PublishedAlgorithmDetail>>({})
  const [catalogExpandedId, setCatalogExpandedId] = useState('')
  const [catalogLoading, setCatalogLoading] = useState(true)
  const [catalogError, setCatalogError] = useState<string | null>(null)
  const [catalogMessage, setCatalogMessage] = useState<string | null>(null)
  const [publishingAlgorithm, setPublishingAlgorithm] = useState(false)
  const emailGate = useEmailVerificationGate()
  const [publishAcknowledged, setPublishAcknowledged] = useState(false)
  const [publishFamilyId, setPublishFamilyId] = useState('')
  const [customAlgorithmDescription, setCustomAlgorithmDescription] = useState('')

  useEffect(() => {
    let cancelled = false
    setCatalogLoading(true)
    setCatalogError(null)
    listAllPublishedAlgorithms()
      .then((items) => {
        if (!cancelled) setAlgorithmCatalog(items)
      })
      .catch((loadError: unknown) => {
        if (!cancelled) setCatalogError(loadError instanceof Error ? loadError.message : 'Could not load published algorithms.')
      })
      .finally(() => {
        if (!cancelled) setCatalogLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  async function inspectPublishedAlgorithm(summary: PublishedAlgorithmSummary): Promise<PublishedAlgorithmDetail | null> {
    const cached = catalogDetails[summary.id]
    if (cached?.version === summary.version) return cached
    setCatalogError(null)
    try {
      const detail = await getPublishedAlgorithm(summary.id, summary.version)
      setCatalogDetails((current) => ({ ...current, [summary.id]: detail }))
      return detail
    } catch (loadError) {
      setCatalogError(loadError instanceof Error ? loadError.message : 'Could not load this algorithm.')
      return null
    }
  }

  async function togglePublishedAlgorithm(summary: PublishedAlgorithmSummary, checked: boolean) {
    if (!checked) {
      setPublishedAlgorithms((current) => current.filter((algorithm) => algorithm.publicationId !== summary.id))
      return
    }
    const detail = await inspectPublishedAlgorithm(summary)
    if (!detail) return
    setPublishedAlgorithms((current) => [
      ...current.filter((algorithm) => algorithm.publicationId !== detail.id),
      publishedAlgorithmSnapshot(detail),
    ])
  }

  async function publishCustomAlgorithmVersion() {
    setCatalogError(null)
    setCatalogMessage(null)
    if (!publishAcknowledged) {
      setCatalogError('Confirm that the source will become public before publishing.')
      return
    }
    const structureError = validatePythonMethodStructure('algorithm', customAlgorithmCode)
    if (!customAlgorithmEnabled || !customAlgorithmName.trim() || structureError) {
      setCatalogError(structureError || 'Enable the researcher-defined algorithm and provide a name first.')
      return
    }
    if (!customAlgorithmDescription.trim()) {
      setCatalogError('Add a short public description before publishing.')
      return
    }
    const gateRequest = { actionLabel: 'Validate and publish', retry: () => void publishRef.current() }
    if (!emailGate.ensureVerified(gateRequest)) return
    setPublishingAlgorithm(true)
    try {
      const validation = await validateResearchPythonFilter({
        stage: 'algorithm',
        source: customAlgorithmCode,
        samples: sampleAlgorithmRows().map((sample, index) => ({
          id: String(index),
          candidate: sample.candidate,
          context: sample.context,
        })) as ResearchPythonFilterSample[],
      })
      if (!validation.valid) throw new Error(validation.error || 'The Python implementation did not pass validation.')
      const published = await publishResearchAlgorithm({
        id: publishFamilyId || undefined,
        name: customAlgorithmName.trim(),
        description: customAlgorithmDescription.trim(),
        source: customAlgorithmCode,
      })
      setCatalogDetails((current) => ({ ...current, [published.id]: published }))
      setAlgorithmCatalog((current) => [published, ...current.filter((algorithm) => algorithm.id !== published.id)])
      setPublishedAlgorithms((current) => [
        ...current.filter((algorithm) => algorithm.publicationId !== published.id),
        publishedAlgorithmSnapshot(published),
      ])
      setPublishFamilyId(published.id)
      setPublishAcknowledged(false)
      setCatalogMessage(
        `Published ${published.name} v${published.version}. Its source is now publicly inspectable and reusable; experiments keep this immutable snapshot even if the catalog entry is later unpublished.`,
      )
    } catch (publishError) {
      if (emailGate.handleError(publishError, gateRequest)) return
      setCatalogError(publishError instanceof Error ? publishError.message : 'Could not publish this algorithm.')
    } finally {
      setPublishingAlgorithm(false)
    }
  }

  /** The latest publish action (a retry from the email-confirmation dialog uses the current form). */
  const publishRef = useRef(publishCustomAlgorithmVersion)
  publishRef.current = publishCustomAlgorithmVersion

  async function prepareNewPublishedVersion(summary: PublishedAlgorithmSummary) {
    const detail = await inspectPublishedAlgorithm(summary)
    if (!detail) return
    onAdoptAlgorithm(detail)
    setCustomAlgorithmDescription(detail.description)
    setPublishFamilyId(detail.id)
    setCatalogMessage(`Editing a new version of ${detail.name}. Existing experiments will continue using v${detail.version}.`)
  }

  async function unpublishAlgorithm(summary: PublishedAlgorithmSummary) {
    const confirmed = window.confirm(
      `Unpublish “${summary.name}” from the catalog? Existing experiments keep their immutable snapshots and remain runnable.`,
    )
    if (!confirmed) return
    setCatalogError(null)
    try {
      await unpublishResearchAlgorithm(summary.id)
      setAlgorithmCatalog(await listAllPublishedAlgorithms())
      setCatalogExpandedId('')
      setCatalogMessage(`${summary.name} was removed from the catalog. Existing experiment snapshots remain runnable.`)
    } catch (removeError) {
      setCatalogError(removeError instanceof Error ? removeError.message : 'Could not unpublish this algorithm.')
    }
  }

  return {
    algorithmCatalog,
    catalogDetails,
    catalogExpandedId,
    setCatalogExpandedId,
    catalogLoading,
    catalogError,
    catalogMessage,
    publishingAlgorithm,
    publishAcknowledged,
    setPublishAcknowledged,
    publishFamilyId,
    setPublishFamilyId,
    customAlgorithmDescription,
    setCustomAlgorithmDescription,
    inspectPublishedAlgorithm,
    togglePublishedAlgorithm,
    publishCustomAlgorithmVersion,
    prepareNewPublishedVersion,
    unpublishAlgorithm,
  }
}
