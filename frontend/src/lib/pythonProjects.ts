import {
  PROJECT_ENTRY_CLASS,
  PROJECT_ENTRY_FILE,
  PROJECT_FILE_PATH_PATTERN,
  PROJECT_LIMITS,
} from './experimentContract.ts'

/**
 * Client-side rules for full Python projects (contract P1): the file set a
 * researcher edits in the builder and stores in `customProjectFiles`. The
 * server re-validates every rule; these checks only exist so the editor can
 * refuse a path or size before a save round-trips. Pure; no I/O.
 */

export type ProjectFiles = Record<string, string>

/** Keeps only `path -> text` pairs; anything else (arrays, numbers, null) becomes an empty project. */
export function normalizeProjectFiles(value: unknown): ProjectFiles {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const files: ProjectFiles = {}
  for (const [path, content] of Object.entries(value as Record<string, unknown>)) {
    if (typeof content === 'string') files[path] = content
  }
  return files
}

/** Entry module first, then the remaining paths alphabetically (directories grouped by name). */
export function sortedProjectPaths(files: ProjectFiles): string[] {
  return Object.keys(files).sort((left, right) => {
    if (left === PROJECT_ENTRY_FILE) return -1
    if (right === PROJECT_ENTRY_FILE) return 1
    return left.localeCompare(right)
  })
}

export function projectTotalChars(files: ProjectFiles): number {
  return Object.values(files).reduce((sum, content) => sum + content.length, 0)
}

/**
 * Path rule for one file. `existing` lets add/rename refuse duplicates;
 * `current` is the path being renamed (allowed to keep its own name).
 */
export function validateProjectFilePath(path: string, existing: readonly string[] = [], current = ''): string | null {
  const clean = path.trim()
  if (!clean) return 'Enter a file path such as helpers.py or data/weights.json.'
  if (clean !== path) return 'The path must not start or end with spaces.'
  if (clean.length > PROJECT_LIMITS.pathMaxLength) return `Paths support at most ${PROJECT_LIMITS.pathMaxLength} characters.`
  if (clean.startsWith('/') || clean.startsWith('\\')) return 'Use a relative path; absolute paths are not allowed.'
  if (clean.split('/').includes('..') || clean.includes('\\')) return 'Paths cannot contain ".." or backslashes.'
  if (clean.split('/').length > PROJECT_LIMITS.pathSegmentsMax) {
    return `Paths can nest at most ${PROJECT_LIMITS.pathSegmentsMax - 1} directories deep.`
  }
  if (!PROJECT_FILE_PATH_PATTERN.test(clean)) {
    return 'Use letters, digits, "_" or "-" per segment and end with .py, .json, .txt, .csv or .md.'
  }
  if (clean !== current && existing.includes(clean)) return `${clean} already exists in this project.`
  return null
}

/** Size rule for one file's content. */
export function validateProjectFileContent(content: string): string | null {
  if (content.length > PROJECT_LIMITS.fileMaxChars) {
    return `Each file supports at most ${PROJECT_LIMITS.fileMaxChars.toLocaleString()} characters (${content.length.toLocaleString()} now).`
  }
  return null
}

/** True when the entry module defines the required class at the top level. */
export function definesRecommenderClass(source: string): boolean {
  return new RegExp(`^class\\s+${PROJECT_ENTRY_CLASS}\\b`, 'm').test(source)
}

export interface ProjectFilesValidation {
  /** Everything a draft save needs: limits, path rules and the entry module. */
  valid: boolean
  /** `valid` plus the entry class; what publishing and validation need. */
  publishable: boolean
  /** First problem per offending path (limits and path rules). */
  fileIssues: Record<string, string>
  /** Project-wide problems in check order, first one first. */
  errors: string[]
  fileCount: number
  totalChars: number
}

/**
 * Checks the whole project against the P1 limits. Path and size problems are
 * per file; count, total size and the entry module are project-wide. The
 * order of `errors` is the order the builder should surface them.
 */
export function validateProjectFiles(files: ProjectFiles): ProjectFilesValidation {
  const paths = Object.keys(files)
  const fileIssues: Record<string, string> = {}
  const errors: string[] = []
  for (const path of paths) {
    const pathError = validateProjectFilePath(path)
    const contentError = pathError ? null : validateProjectFileContent(files[path] ?? '')
    const issue = pathError ?? contentError
    if (issue) fileIssues[path] = issue
  }
  if (paths.length === 0) errors.push(`Add at least ${PROJECT_ENTRY_FILE} to the project.`)
  if (paths.length > PROJECT_LIMITS.filesMax) {
    errors.push(`A project supports at most ${PROJECT_LIMITS.filesMax} files (${paths.length} now).`)
  }
  const totalChars = projectTotalChars(files)
  if (totalChars > PROJECT_LIMITS.totalMaxChars) {
    errors.push(`All files together support at most ${PROJECT_LIMITS.totalMaxChars.toLocaleString()} characters (${totalChars.toLocaleString()} now).`)
  }
  for (const [path, issue] of Object.entries(fileIssues)) errors.push(`${path}: ${issue}`)
  const entry = files[PROJECT_ENTRY_FILE]
  if (paths.length > 0 && entry === undefined) {
    errors.push(`The project needs a ${PROJECT_ENTRY_FILE} entry module.`)
  }
  const valid = errors.length === 0
  let publishable = valid
  if (valid && entry !== undefined && !definesRecommenderClass(entry)) {
    errors.push(`${PROJECT_ENTRY_FILE} must define class ${PROJECT_ENTRY_CLASS} with a rank(self, request) method.`)
    publishable = false
  }
  return { valid, publishable, fileIssues, errors, fileCount: paths.length, totalChars }
}

/** Immutable operations used by the project editor; every one returns a new object. */
export function upsertProjectFile(files: ProjectFiles, path: string, content: string): ProjectFiles {
  return { ...files, [path]: content }
}

export function removeProjectFile(files: ProjectFiles, path: string): ProjectFiles {
  const next = { ...files }
  delete next[path]
  return next
}

export function renameProjectFile(files: ProjectFiles, from: string, to: string): ProjectFiles {
  if (from === to || !(from in files)) return files
  const next: ProjectFiles = {}
  for (const [path, content] of Object.entries(files)) next[path === from ? to : path] = content
  return next
}

/* ---------- starter template ---------- */

const STARTER_RECOMMENDER = `"""Starter recommender for a YourExperimenThub Python project arm.

The platform runs this project in an isolated CPU sandbox (numpy, scipy,
pandas and scikit-learn are preinstalled; add pinned packages through an
environment). One Recommender instance serves one experiment: fit() is
called once with the experiment data, then rank() once per recommendation
request. README.md in this project documents both payloads.
"""
import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

from features import candidate_text, positive_video_ids


class Recommender:
    def __init__(self):
        # No arguments: configure everything here or in fit().
        self.vectorizer = TfidfVectorizer(stop_words="english")
        self.matrix = None
        self.row_by_video_id = {}

    def fit(self, dataset):
        """Optional. dataset = {"videos": [...], "interactions": [...]}."""
        videos = dataset.get("videos", [])
        texts = [candidate_text(video) for video in videos] or ["empty"]
        self.matrix = self.vectorizer.fit_transform(texts)
        self.row_by_video_id = {video["videoId"]: i for i, video in enumerate(videos)}

    def rank(self, request):
        """Required. Return {videoId: score}; omitted candidates are excluded."""
        candidates = request["candidates"]
        liked = positive_video_ids(request.get("interactions", []), request["participantId"])
        rows = [self.row_by_video_id[v] for v in liked if v in self.row_by_video_id]
        if rows and self.matrix is not None:
            profile = np.asarray(self.matrix[rows].mean(axis=0))
            texts = [candidate_text(candidate) for candidate in candidates]
            similarity = cosine_similarity(self.vectorizer.transform(texts), profile).ravel()
        else:
            similarity = np.zeros(len(candidates))
        scores = {}
        for index, candidate in enumerate(candidates):
            if candidate["videoId"] in liked:
                continue  # already seen: leaving it out of the mapping excludes it
            popularity = np.log1p(float(candidate.get("viewCount") or 0))
            scores[candidate["videoId"]] = float(similarity[index]) + 0.001 * float(popularity)
        return scores
`

const STARTER_FEATURES = `"""Helpers imported by recommender.py. Any module in the project can be imported."""

POSITIVE_EVENTS = {"like", "click"}


def candidate_text(video):
    """Text used for the TF-IDF profile: title, description and tags."""
    tags = video.get("tags") or []
    return " ".join([video.get("title") or "", video.get("description") or "", " ".join(tags)])


def _rating(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return 0.0


def positive_video_ids(interactions, participant_id):
    """Videos this participant liked, clicked or rated 4+. Interaction fields arrive as strings."""
    liked = set()
    for row in interactions:
        if row.get("userId") != participant_id:
            continue
        if row.get("liked") == "true" or row.get("eventType") in POSITIVE_EVENTS or _rating(row.get("rating")) >= 4:
            liked.add(row.get("videoId"))
    return liked
`

const STARTER_README = `# Python project contract

- Files: up to ${PROJECT_LIMITS.filesMax}, each up to ${PROJECT_LIMITS.fileMaxChars.toLocaleString('en-US')} characters, ${PROJECT_LIMITS.totalMaxChars.toLocaleString('en-US')} in total.
  Paths are relative (\`a/b/c/name.py\`, at most ${PROJECT_LIMITS.pathSegmentsMax - 1} directories) and end with .py, .json, .txt, .csv or .md.
- Entry point: \`${PROJECT_ENTRY_FILE}\` must define \`class ${PROJECT_ENTRY_CLASS}\`:

    class Recommender:
        def __init__(self): ...                    # no arguments
        def fit(self, dataset: dict) -> None: ...  # optional, once per sandbox
        def rank(self, request: dict) -> dict: ... # required

- dataset = {"videos": [Candidate...], "interactions": [Interaction...]}
  Candidate: videoId, title, description, tags (list of str), providerId, publishedAt,
  viewCount, likeCount, dislikeCount, commentCount, position, hasEngagementData.
  Interaction (all strings): userId, videoId, eventType, rating, liked, watchTimeMs,
  createdAt, metadata (JSON text).
- request = {"participantId", "algorithmId", "limit", "sourceVideoId" (optional),
  "candidates": [Candidate...], "interactions": [Interaction...]}
- rank() returns {videoId: score} with finite numbers. Candidates missing from the
  mapping are excluded (this is how a project filters). Unknown ids or non-finite
  scores fail the call. The platform sorts by score descending (ties keep the
  candidate order) and truncates to "limit".
- Project arms replace the experiment's pre- and post-filters: the project owns the
  whole pipeline. The preinstalled "yeh" package offers the built-in filters as helpers.
- Sandbox: CPU only, no network, read-only project files, 1 GB memory. Time limits:
  load+init 30 s, fit 120 s, rank 5 s. print() and stderr (up to 16 KB) are shown
  during validation only.
`

/** Fresh copies of the starter files (a documented `Recommender` + helper module + contract notes). */
export function createProjectStarterFiles(): ProjectFiles {
  return {
    [PROJECT_ENTRY_FILE]: STARTER_RECOMMENDER,
    'features.py': STARTER_FEATURES,
    'README.md': STARTER_README,
  }
}
