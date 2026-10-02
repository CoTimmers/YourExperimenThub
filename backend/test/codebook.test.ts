import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PARTICIPANT_INTERACTION_EVENT_TYPES } from '../../frontend/src/lib/experimentContract.ts';
import { RESEARCH_TABLES, SHARED_RESEARCH_TABLES } from '../src/modules/research/schemas.js';
import {
  OWNER_TABLE_COLUMNS,
  SHARED_TABLE_COLUMNS,
  ownerRowSerializer,
  sharedRowSerializer,
  studyExportMeta,
} from '../src/modules/research/tables.js';

// docs/CODEBOOK.md documents every column the exports emit (the web app shows
// it at /guide/codebook). This test parses its tables so the codebook cannot
// silently go stale: a column added to, renamed in or removed from an export
// — or from the whole-study JSON `meta` — fails here until the codebook says
// what it is.

const CODEBOOK = readFileSync(new URL('../../docs/CODEBOOK.md', import.meta.url), 'utf8');

/** The first-column names (`` `name` ``) of the first table after the heading `### <name>`, with their cells. */
function documentedRows(section: string): Map<string, string[]> {
  const lines = CODEBOOK.split('\n');
  const start = lines.findIndex((line) => line.trim() === `### ${section}`);
  expect(start, `docs/CODEBOOK.md has no "### ${section}" section`).toBeGreaterThanOrEqual(0);
  const rows = new Map<string, string[]>();
  let inTable = false;
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(line)) break;
    if (!line.trim().startsWith('|')) {
      if (inTable) break;
      continue;
    }
    inTable = true;
    // Split on unescaped pipes (cells may hold `a\|b`).
    const cells = line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((cell) => cell.trim());
    const name = /^`([^`]+)`$/.exec(cells[0] ?? '')?.[1];
    if (name) rows.set(name, cells);
  }
  return rows;
}

const at = '2026-10-01T12:00:00.000Z';
const date = new Date(at);

/** One stored row per table, every column set (the serializers read only these). */
const SAMPLE_ROWS: Record<(typeof RESEARCH_TABLES)[number], Record<string, unknown>> = {
  videos: {
    experimentId: 'e', videoId: 'v', source: 'youtube', sourceId: 'v', title: '', url: '', providerUrl: '', thumbnailUrl: '',
    description: '', channelTitle: '', publishedAt: '', durationSeconds: 0, viewCount: '', likeCount: '', commentCount: '',
    tags: '', metadataJson: null, enrichmentStatus: 'pending', enrichedAt: '', enrichmentError: '', enrichmentClaimId: '',
    enrichmentClaimedAt: null, datasetName: '', position: 1, playable: true, inDataset: true,
  },
  users: {
    experimentId: 'e', participantId: 'p', externalId: '', accountId: null, source: 'open', profile: '', contactAgain: false,
    algorithmId: 'a', assignmentSource: 'single', joinedAt: at, consentedAt: date, consentTextHash: '', skippedVideoCount: 0,
  },
  interactions: {
    experimentId: 'e', interactionId: 'i', participantId: 'p', videoId: 'v', eventType: 'rating', rating: '4', liked: '',
    watchTimeMs: '', algorithmId: 'a', rank: '', recommendationSetId: '', recommendedVideoIds: '', recommendationLatencyMs: '',
    textFeedback: '', createdAt: at, source: 'runtime', metadata: '',
  },
  questionnaireResponses: {
    experimentId: 'e', participantId: 'p', questionId: 'q', questionText: 'Q?', questionType: 'likert', answerText: '3',
    answerValue: 3, submissionId: 's', submittedAt: date,
  },
  syntheticLlmCalls: {
    experimentId: 'e', callId: 'c', participantId: 'p', personaId: 'x', personaName: 'X', personaRun: 1, callType: 'questionnaire',
    phase: 'questionnaire', sequence: 1, attempt: 1, videoId: '', recommendationSetId: '', model: 'm', systemPrompt: '',
    userPrompt: '', rawAnswer: '', parsedAnswer: null, status: 'completed', error: '', latencyMs: 1, resultStatus: 'persisted',
    createdAt: date,
  },
  rankingEvents: {
    id: 'r', experimentId: 'e', participantId: 'p', algorithmId: 'a', outcome: 'python', reason: 'none', warnings: [],
    candidateCount: 1, returnedCount: 1, latencyMs: 1, source: 'participant', slateId: 's', createdAt: date,
  },
  algorithms: { experimentId: 'e', algorithmId: 'a', label: 'A', source: 'baseline', shared: false, trainBeforeStart: false, warmupInteractions: 0 },
  feedbackQuestions: { experimentId: 'e', questionId: 'q', text: 'Q?', type: 'likert', position: 1 },
};

describe('docs/CODEBOOK.md (the export codebook)', () => {
  it('documents exactly the columns of every exported table, in a section of its own', () => {
    for (const table of RESEARCH_TABLES) {
      expect([...documentedRows(table).keys()].sort(), table).toEqual([...OWNER_TABLE_COLUMNS[table]].sort());
    }
  });

  it('matches what the serializers emit (owner rows, and shared rows minus the removed columns)', () => {
    for (const table of RESEARCH_TABLES) {
      const row = ownerRowSerializer(table)(SAMPLE_ROWS[table] as never);
      expect(Object.keys(row), table).toEqual([...OWNER_TABLE_COLUMNS[table]]);
    }
    for (const table of SHARED_RESEARCH_TABLES) {
      const row = sharedRowSerializer(table, { id: 'e', dataEpoch: 'epoch' })(SAMPLE_ROWS[table] as never);
      expect(Object.keys(row), table).toEqual([...SHARED_TABLE_COLUMNS[table]]);
      // A column a shared dataset leaves out is documented as absent; every other one says what sharing does to it.
      const documented = documentedRows(table);
      for (const column of OWNER_TABLE_COLUMNS[table]) {
        const shared = documented.get(column)?.[4] ?? '';
        expect(shared, `${table}.${column}: the Shared cell`).not.toBe('');
        expect(shared === 'column absent', `${table}.${column}`).toBe(!SHARED_TABLE_COLUMNS[table].includes(column));
      }
    }
  });

  it('documents the provenance block of the whole-study JSON export', () => {
    const meta = studyExportMeta('owner', { id: 'e', code: 'CODE', dataEpoch: 'epoch', syncVersion: 3 }, date);
    expect([...documentedRows('meta').keys()].sort()).toEqual(Object.keys(meta).sort());
    expect(meta).toMatchObject({ scope: 'owner', studyCode: 'CODE', generatedAt: at, syncVersion: 3, dataEpoch: 'epoch' });
    expect(meta.codebook).toMatch(/\/guide\/codebook$/);
    expect(meta.appVersion).toMatch(/^\d+\.\d+\.\d+/);
    // A shared dataset never names the study code (a participant credential),
    // nor the deployed build (REVIEW-D 9): the owner's export keeps them.
    const shared = studyExportMeta('shared', { id: 'e', code: 'CODE', dataEpoch: 'epoch', syncVersion: 3 }, date);
    expect(shared).toMatchObject({ studyCode: '', appVersion: '', appCommit: '' });
    expect(Object.keys(shared)).toEqual(Object.keys(meta));
  });

  it('documents every event type the participant pages record', () => {
    const lines = CODEBOOK.split('\n');
    const start = lines.findIndex((line) => line.trim() === '#### Event types');
    expect(start).toBeGreaterThanOrEqual(0);
    const table = lines.slice(start + 1, lines.findIndex((line, index) => index > start && /^#{1,6}\s/.test(line))).join('\n');
    for (const eventType of PARTICIPANT_INTERACTION_EVENT_TYPES) expect(table, eventType).toContain(`| \`${eventType}\` |`);
  });
});
