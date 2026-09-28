-- Native PostgreSQL types (hand-edited, data-preserving).
--
--   enum-like text columns -> native enums
--   JSON stored in text    -> jsonb (+ shape CHECK constraints)
--   Video.tags (a,b,c)     -> text[] (normalized) + GIN index
--   video search           -> pg_trgm GIN indexes (ILIKE '%…%')
--   counters and sizes     -> non-negative CHECK constraints
--
-- Every conversion is ALTER COLUMN … TYPE … USING, never DROP + ADD. Legacy
-- values outside a closed set are first normalized to what the API already
-- reported for them (e.g. a participantMode other than emailInvites/synthetic
-- was served as openCode), so responses do not change. Audit columns with no
-- such fallback (LLM call and ranking event enums) abort the migration
-- instead of guessing. The empty string stays a valid label where the API
-- emits it (ranking reason, legacy invitation delivery status).
--
-- Prisma does not model CHECK constraints, extensions, functions or
-- expression indexes, and `prisma migrate diff` (npm run db:check) ignores
-- them: they exist only here.

-- ---------------------------------------------------------------------------
-- Extension and migration helpers (the helpers are dropped at the end)
-- ---------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- JSON text -> jsonb; NULL when the text is not valid JSON. jsonb cannot hold
-- the \u0000 escape, so a second attempt replaces it with U+FFFD.
CREATE FUNCTION "_yeh_try_jsonb"(value text) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  BEGIN
    RETURN value::jsonb;
  EXCEPTION WHEN others THEN
    NULL;
  END;
  BEGIN
    RETURN replace(value, '\u0000', '�')::jsonb;
  EXCEPTION WHEN others THEN
    RETURN NULL;
  END;
END
$$;

-- JSON text -> jsonb of the expected type (array/object), else `fallback`:
-- the value the API already served for empty, corrupt or mistyped text.
CREATE FUNCTION "_yeh_jsonb_or"(value text, expected text, fallback jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  parsed jsonb := "_yeh_try_jsonb"(value);
BEGIN
  IF jsonb_typeof(parsed) = expected THEN
    RETURN parsed;
  END IF;
  RETURN fallback;
END
$$;

-- "a, B ,,a" -> {a,b}: the upload/patch normalization (trim, lowercase, drop
-- empty, first occurrence wins).
CREATE FUNCTION "_yeh_normalize_tags"(value text) RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(array_agg(tag ORDER BY first_position), ARRAY[]::text[])
  FROM (
    SELECT lower(regexp_replace(part, '^\s+|\s+$', '', 'g')) AS tag, min(position) AS first_position
    FROM unnest(string_to_array(value, ',')) WITH ORDINALITY AS parts(part, position)
    WHERE regexp_replace(part, '^\s+|\s+$', '', 'g') <> ''
    GROUP BY 1
  ) normalized
$$;

-- ---------------------------------------------------------------------------
-- Audit enums have no safe fallback: refuse to convert unexpected values.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  problems text;
BEGIN
  SELECT string_agg(format('%s = %L (%s rows)', col, value, n), '; ' ORDER BY col, value)
  INTO problems
  FROM (
    SELECT 'ResearchExperimentSyntheticLlmCall.callType' AS col, "callType" AS value, count(*) AS n
    FROM "ResearchExperimentSyntheticLlmCall"
    WHERE "callType" NOT IN ('video_feedback', 'recommendation_choice', 'questionnaire')
    GROUP BY 1, 2
    UNION ALL
    SELECT 'ResearchExperimentSyntheticLlmCall.phase', "phase", count(*)
    FROM "ResearchExperimentSyntheticLlmCall"
    WHERE "phase" NOT IN ('training', 'warmup', 'recommendation', 'questionnaire')
    GROUP BY 1, 2
    UNION ALL
    SELECT 'ResearchExperimentSyntheticLlmCall.status', "status", count(*)
    FROM "ResearchExperimentSyntheticLlmCall"
    WHERE "status" NOT IN ('running', 'completed', 'repaired', 'invalid', 'failed')
    GROUP BY 1, 2
    UNION ALL
    SELECT 'ResearchExperimentSyntheticLlmCall.resultStatus', "resultStatus", count(*)
    FROM "ResearchExperimentSyntheticLlmCall"
    WHERE "resultStatus" NOT IN ('pending', 'persisted', 'discarded')
    GROUP BY 1, 2
    UNION ALL
    SELECT 'ResearchExperimentRankingEvent.outcome', "outcome", count(*)
    FROM "ResearchExperimentRankingEvent"
    WHERE "outcome" NOT IN ('python', 'fallback')
    GROUP BY 1, 2
    UNION ALL
    SELECT 'ResearchExperimentRankingEvent.reason', "reason", count(*)
    FROM "ResearchExperimentRankingEvent"
    WHERE "reason" NOT IN ('', 'unavailable', 'unusable_result', 'capacity', 'stage_errors', 'project_error')
    GROUP BY 1, 2
    UNION ALL
    SELECT 'ResearchExperimentRankingEvent.source', "source", count(*)
    FROM "ResearchExperimentRankingEvent"
    WHERE "source" NOT IN ('participant', 'synthetic')
    GROUP BY 1, 2
  ) unexpected;
  IF problems IS NOT NULL THEN
    RAISE EXCEPTION 'native_types: audit rows hold values outside their enum: %', problems
      USING HINT = 'Correct or delete these rows, run `prisma migrate resolve --rolled-back` for this migration, then deploy again.';
  END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- Normalize legacy values to what the API already reported for them
-- ---------------------------------------------------------------------------
-- toOwnUser()/toAuthUser() served anything but "participant" as "researcher".
UPDATE "User" SET "accountType" = 'researcher'
WHERE "accountType" NOT IN ('researcher', 'participant');
-- Unknown visibilities behaved as unlisted: reachable by id, never listed.
UPDATE "Video" SET "visibility" = 'unlisted'
WHERE "visibility" NOT IN ('public', 'unlisted', 'private');
-- A reaction of another type was read as "none" (no reaction) and counted
-- nowhere; the row itself only blocked a later like/dislike.
DELETE FROM "VideoReaction" WHERE "type" NOT IN ('like', 'dislike');
-- Unknown statuses were never open to participants nor archived: drafts.
UPDATE "ResearchExperiment" SET "status" = 'draft'
WHERE "status" NOT IN ('draft', 'published', 'archived');
-- toDraft() fallbacks.
UPDATE "ResearchExperiment" SET "experimentPurpose" = 'recommender'
WHERE "experimentPurpose" NOT IN ('recommender', 'training');
UPDATE "ResearchExperiment" SET "trainingVideoSelection" = 'random'
WHERE "trainingVideoSelection" NOT IN ('random', 'predefined');
UPDATE "ResearchExperiment" SET "participantMode" = 'openCode'
WHERE "participantMode" NOT IN ('openCode', 'emailInvites', 'synthetic');
UPDATE "ResearchExperiment" SET "algorithmAssignmentMode" = 'roundRobin'
WHERE "algorithmAssignmentMode" NOT IN ('roundRobin', 'manual');
UPDATE "ResearchExperiment" SET "customAlgorithmMode" = 'function'
WHERE "customAlgorithmMode" NOT IN ('function', 'project');
-- Not an active run (the lease only claims queued/running): idle.
UPDATE "ResearchExperiment" SET "syntheticRunStatus" = 'idle'
WHERE "syntheticRunStatus" NOT IN ('idle', 'queued', 'running', 'completed', 'failed');
-- invitationStatus() treated unknown delivery states like legacy "" rows.
UPDATE "ResearchExperimentInvitation" SET "deliveryStatus" = ''
WHERE "deliveryStatus" NOT IN ('', 'queued', 'not_configured', 'sent', 'failed');
-- toEnvironmentPayload() reported unknown statuses as "building" (the refresh
-- now resolves them like any other building row).
UPDATE "ResearchEnvironment" SET "status" = 'building'
WHERE "status" NOT IN ('building', 'ready', 'failed');

-- Counters and sizes never go below zero; clamp legacy drift before the CHECKs.
UPDATE "User" SET "subscriberCount" = 0 WHERE "subscriberCount" < 0;
UPDATE "User" SET "storageUsedBytes" = 0 WHERE "storageUsedBytes" < 0;
UPDATE "User" SET "authVersion" = 0 WHERE "authVersion" < 0;
UPDATE "Video" SET "viewCount" = 0 WHERE "viewCount" < 0;
UPDATE "Video" SET "likeCount" = 0 WHERE "likeCount" < 0;
UPDATE "Video" SET "dislikeCount" = 0 WHERE "dislikeCount" < 0;
UPDATE "Video" SET "commentCount" = 0 WHERE "commentCount" < 0;
UPDATE "Video" SET "fileSize" = 0 WHERE "fileSize" < 0;
UPDATE "Comment" SET "likeCount" = 0 WHERE "likeCount" < 0;
UPDATE "Comment" SET "replyCount" = 0 WHERE "replyCount" < 0;
UPDATE "ResearchExperiment" SET "participantCount" = 0 WHERE "participantCount" < 0;
UPDATE "ResearchExperiment" SET "syncVersion" = 0 WHERE "syncVersion" < 0;
UPDATE "ResearchExperiment" SET "nextAssignmentIndex" = 0 WHERE "nextAssignmentIndex" < 0;
UPDATE "ResearchExperiment" SET "syntheticRunCompleted" = 0 WHERE "syntheticRunCompleted" < 0;
UPDATE "ResearchExperiment" SET "syntheticRunTotal" = 0 WHERE "syntheticRunTotal" < 0;
UPDATE "ResearchExperimentRankingEvent" SET "candidateCount" = 0 WHERE "candidateCount" < 0;
UPDATE "ResearchExperimentRankingEvent" SET "returnedCount" = 0 WHERE "returnedCount" < 0;
UPDATE "ResearchExperimentRankingEvent" SET "latencyMs" = 0 WHERE "latencyMs" < 0;
UPDATE "ResearchEnvironment" SET "sizeBytes" = 0 WHERE "sizeBytes" < 0;
UPDATE "ResearchComputeUsage" SET "cpuMs" = 0 WHERE "cpuMs" < 0;

-- ---------------------------------------------------------------------------
-- Enum types (value order = Prisma schema order)
-- ---------------------------------------------------------------------------
CREATE TYPE "AccountType" AS ENUM ('researcher', 'participant');
CREATE TYPE "VideoVisibility" AS ENUM ('public', 'unlisted', 'private');
CREATE TYPE "VideoReactionType" AS ENUM ('like', 'dislike');
CREATE TYPE "ExperimentStatus" AS ENUM ('draft', 'published', 'archived');
CREATE TYPE "ExperimentPurpose" AS ENUM ('recommender', 'training');
CREATE TYPE "TrainingVideoSelection" AS ENUM ('random', 'predefined');
CREATE TYPE "ParticipantMode" AS ENUM ('openCode', 'emailInvites', 'synthetic');
CREATE TYPE "SyntheticRunStatus" AS ENUM ('idle', 'queued', 'running', 'completed', 'failed');
CREATE TYPE "AlgorithmAssignmentMode" AS ENUM ('roundRobin', 'manual');
CREATE TYPE "CustomAlgorithmMode" AS ENUM ('function', 'project');
CREATE TYPE "InvitationDeliveryStatus" AS ENUM ('', 'queued', 'not_configured', 'sent', 'failed');
CREATE TYPE "SyntheticLlmCallType" AS ENUM ('video_feedback', 'recommendation_choice', 'questionnaire');
CREATE TYPE "SyntheticLlmCallPhase" AS ENUM ('training', 'warmup', 'recommendation', 'questionnaire');
CREATE TYPE "SyntheticLlmCallStatus" AS ENUM ('running', 'completed', 'repaired', 'invalid', 'failed');
CREATE TYPE "SyntheticLlmCallResultStatus" AS ENUM ('pending', 'persisted', 'discarded');
CREATE TYPE "RankingOutcome" AS ENUM ('python', 'fallback');
CREATE TYPE "RankingReason" AS ENUM ('', 'unavailable', 'unusable_result', 'capacity', 'stage_errors', 'project_error');
CREATE TYPE "RankingEventSource" AS ENUM ('participant', 'synthetic');
CREATE TYPE "EnvironmentStatus" AS ENUM ('building', 'ready', 'failed');

-- ---------------------------------------------------------------------------
-- In-place conversions: one ALTER TABLE (one rewrite) per table. DROP DEFAULT
-- runs before the type change and SET DEFAULT after it; indexes on converted
-- columns are rebuilt by PostgreSQL.
-- ---------------------------------------------------------------------------
ALTER TABLE "User"
  ALTER COLUMN "accountType" DROP DEFAULT,
  ALTER COLUMN "accountType" TYPE "AccountType" USING "accountType"::"AccountType",
  ALTER COLUMN "accountType" SET DEFAULT 'researcher';

ALTER TABLE "Video"
  ALTER COLUMN "tags" DROP DEFAULT,
  ALTER COLUMN "tags" TYPE TEXT[] USING "_yeh_normalize_tags"("tags"),
  ALTER COLUMN "tags" SET DEFAULT ARRAY[]::TEXT[],
  ALTER COLUMN "visibility" DROP DEFAULT,
  ALTER COLUMN "visibility" TYPE "VideoVisibility" USING "visibility"::"VideoVisibility",
  ALTER COLUMN "visibility" SET DEFAULT 'public';

ALTER TABLE "VideoReaction"
  ALTER COLUMN "type" TYPE "VideoReactionType" USING "type"::"VideoReactionType";

ALTER TABLE "ResearchExperiment"
  ALTER COLUMN "status" TYPE "ExperimentStatus" USING "status"::"ExperimentStatus",
  ALTER COLUMN "experimentPurpose" DROP DEFAULT,
  ALTER COLUMN "experimentPurpose" TYPE "ExperimentPurpose" USING "experimentPurpose"::"ExperimentPurpose",
  ALTER COLUMN "experimentPurpose" SET DEFAULT 'recommender',
  ALTER COLUMN "trainingVideoSelection" DROP DEFAULT,
  ALTER COLUMN "trainingVideoSelection" TYPE "TrainingVideoSelection" USING "trainingVideoSelection"::"TrainingVideoSelection",
  ALTER COLUMN "trainingVideoSelection" SET DEFAULT 'random',
  ALTER COLUMN "participantMode" DROP DEFAULT,
  ALTER COLUMN "participantMode" TYPE "ParticipantMode" USING "participantMode"::"ParticipantMode",
  ALTER COLUMN "participantMode" SET DEFAULT 'openCode',
  ALTER COLUMN "syntheticRunStatus" DROP DEFAULT,
  ALTER COLUMN "syntheticRunStatus" TYPE "SyntheticRunStatus" USING "syntheticRunStatus"::"SyntheticRunStatus",
  ALTER COLUMN "syntheticRunStatus" SET DEFAULT 'idle',
  ALTER COLUMN "algorithmAssignmentMode" DROP DEFAULT,
  ALTER COLUMN "algorithmAssignmentMode" TYPE "AlgorithmAssignmentMode" USING "algorithmAssignmentMode"::"AlgorithmAssignmentMode",
  ALTER COLUMN "algorithmAssignmentMode" SET DEFAULT 'roundRobin',
  ALTER COLUMN "customAlgorithmMode" DROP DEFAULT,
  ALTER COLUMN "customAlgorithmMode" TYPE "CustomAlgorithmMode" USING "customAlgorithmMode"::"CustomAlgorithmMode",
  ALTER COLUMN "customAlgorithmMode" SET DEFAULT 'function',
  ALTER COLUMN "participantEmails" DROP DEFAULT,
  ALTER COLUMN "participantEmails" TYPE JSONB USING "_yeh_jsonb_or"("participantEmails", 'array', '[]'),
  ALTER COLUMN "participantEmails" SET DEFAULT '[]',
  ALTER COLUMN "syntheticPersonas" DROP DEFAULT,
  ALTER COLUMN "syntheticPersonas" TYPE JSONB USING "_yeh_jsonb_or"("syntheticPersonas", 'array', '[]'),
  ALTER COLUMN "syntheticPersonas" SET DEFAULT '[]',
  ALTER COLUMN "algorithms" DROP DEFAULT,
  ALTER COLUMN "algorithms" TYPE JSONB USING "_yeh_jsonb_or"("algorithms", 'array', '[]'),
  ALTER COLUMN "algorithms" SET DEFAULT '[]',
  ALTER COLUMN "publishedAlgorithms" DROP DEFAULT,
  ALTER COLUMN "publishedAlgorithms" TYPE JSONB USING "_yeh_jsonb_or"("publishedAlgorithms", 'array', '[]'),
  ALTER COLUMN "publishedAlgorithms" SET DEFAULT '[]',
  ALTER COLUMN "customProjectFiles" DROP DEFAULT,
  ALTER COLUMN "customProjectFiles" TYPE JSONB USING "_yeh_jsonb_or"("customProjectFiles", 'object', '{}'),
  ALTER COLUMN "customProjectFiles" SET DEFAULT '{}',
  ALTER COLUMN "preFilterMethods" DROP DEFAULT,
  ALTER COLUMN "preFilterMethods" TYPE JSONB USING "_yeh_jsonb_or"("preFilterMethods", 'array', '[]'),
  ALTER COLUMN "preFilterMethods" SET DEFAULT '[]',
  ALTER COLUMN "postFilterMethods" DROP DEFAULT,
  ALTER COLUMN "postFilterMethods" TYPE JSONB USING "_yeh_jsonb_or"("postFilterMethods", 'array', '[]'),
  ALTER COLUMN "postFilterMethods" SET DEFAULT '[]',
  ALTER COLUMN "feedbackTypes" DROP DEFAULT,
  ALTER COLUMN "feedbackTypes" TYPE JSONB USING "_yeh_jsonb_or"("feedbackTypes", 'array', '[]'),
  ALTER COLUMN "feedbackTypes" SET DEFAULT '[]',
  ALTER COLUMN "questions" DROP DEFAULT,
  ALTER COLUMN "questions" TYPE JSONB USING "_yeh_jsonb_or"("questions", 'array', '[]'),
  ALTER COLUMN "questions" SET DEFAULT '[]';

ALTER TABLE "ResearchExperimentInvitation"
  ALTER COLUMN "deliveryStatus" DROP DEFAULT,
  ALTER COLUMN "deliveryStatus" TYPE "InvitationDeliveryStatus" USING "deliveryStatus"::"InvitationDeliveryStatus",
  ALTER COLUMN "deliveryStatus" SET DEFAULT '';

-- "" (no metadata), invalid JSON and JSON null all become SQL NULL ("" on the wire).
ALTER TABLE "ResearchExperimentVideo"
  ALTER COLUMN "metadataJson" DROP DEFAULT,
  ALTER COLUMN "metadataJson" DROP NOT NULL,
  ALTER COLUMN "metadataJson" TYPE JSONB USING NULLIF("_yeh_try_jsonb"("metadataJson"), 'null'::jsonb);

-- "" (no validated answer yet / failed call) becomes SQL NULL ("" on the wire).
ALTER TABLE "ResearchExperimentSyntheticLlmCall"
  ALTER COLUMN "callType" TYPE "SyntheticLlmCallType" USING "callType"::"SyntheticLlmCallType",
  ALTER COLUMN "phase" TYPE "SyntheticLlmCallPhase" USING "phase"::"SyntheticLlmCallPhase",
  ALTER COLUMN "status" TYPE "SyntheticLlmCallStatus" USING "status"::"SyntheticLlmCallStatus",
  ALTER COLUMN "resultStatus" DROP DEFAULT,
  ALTER COLUMN "resultStatus" TYPE "SyntheticLlmCallResultStatus" USING "resultStatus"::"SyntheticLlmCallResultStatus",
  ALTER COLUMN "resultStatus" SET DEFAULT 'pending',
  ALTER COLUMN "parsedAnswer" DROP NOT NULL,
  ALTER COLUMN "parsedAnswer" TYPE JSONB USING NULLIF("_yeh_try_jsonb"("parsedAnswer"), 'null'::jsonb);

ALTER TABLE "ResearchExperimentRankingEvent"
  ALTER COLUMN "outcome" TYPE "RankingOutcome" USING "outcome"::"RankingOutcome",
  ALTER COLUMN "reason" DROP DEFAULT,
  ALTER COLUMN "reason" TYPE "RankingReason" USING "reason"::"RankingReason",
  ALTER COLUMN "reason" SET DEFAULT '',
  ALTER COLUMN "source" TYPE "RankingEventSource" USING "source"::"RankingEventSource",
  ALTER COLUMN "warnings" DROP DEFAULT,
  ALTER COLUMN "warnings" TYPE JSONB USING "_yeh_jsonb_or"("warnings", 'array', '[]'),
  ALTER COLUMN "warnings" SET DEFAULT '[]';

ALTER TABLE "ResearchEnvironment"
  ALTER COLUMN "status" DROP DEFAULT,
  ALTER COLUMN "status" TYPE "EnvironmentStatus" USING "status"::"EnvironmentStatus",
  ALTER COLUMN "status" SET DEFAULT 'building',
  ALTER COLUMN "packages" DROP DEFAULT,
  ALTER COLUMN "packages" TYPE JSONB USING "_yeh_jsonb_or"("packages", 'array', '[]'),
  ALTER COLUMN "packages" SET DEFAULT '[]';

-- ---------------------------------------------------------------------------
-- CHECK constraints
-- ---------------------------------------------------------------------------
ALTER TABLE "User"
  ADD CONSTRAINT "User_subscriberCount_nonnegative" CHECK ("subscriberCount" >= 0),
  ADD CONSTRAINT "User_storageUsedBytes_nonnegative" CHECK ("storageUsedBytes" >= 0),
  ADD CONSTRAINT "User_authVersion_nonnegative" CHECK ("authVersion" >= 0);

ALTER TABLE "Video"
  ADD CONSTRAINT "Video_viewCount_nonnegative" CHECK ("viewCount" >= 0),
  ADD CONSTRAINT "Video_likeCount_nonnegative" CHECK ("likeCount" >= 0),
  ADD CONSTRAINT "Video_dislikeCount_nonnegative" CHECK ("dislikeCount" >= 0),
  ADD CONSTRAINT "Video_commentCount_nonnegative" CHECK ("commentCount" >= 0),
  ADD CONSTRAINT "Video_fileSize_nonnegative" CHECK ("fileSize" >= 0),
  -- Normalized tags: no NULL or empty elements.
  ADD CONSTRAINT "Video_tags_normalized" CHECK (array_position("tags", NULL) IS NULL AND array_position("tags", '') IS NULL);

ALTER TABLE "Comment"
  ADD CONSTRAINT "Comment_likeCount_nonnegative" CHECK ("likeCount" >= 0),
  ADD CONSTRAINT "Comment_replyCount_nonnegative" CHECK ("replyCount" >= 0);

ALTER TABLE "ResearchExperiment"
  ADD CONSTRAINT "ResearchExperiment_participantCount_nonnegative" CHECK ("participantCount" >= 0),
  ADD CONSTRAINT "ResearchExperiment_syncVersion_nonnegative" CHECK ("syncVersion" >= 0),
  ADD CONSTRAINT "ResearchExperiment_nextAssignmentIndex_nonnegative" CHECK ("nextAssignmentIndex" >= 0),
  ADD CONSTRAINT "ResearchExperiment_syntheticRunCompleted_nonnegative" CHECK ("syntheticRunCompleted" >= 0),
  ADD CONSTRAINT "ResearchExperiment_syntheticRunTotal_nonnegative" CHECK ("syntheticRunTotal" >= 0),
  ADD CONSTRAINT "ResearchExperiment_participantEmails_array" CHECK (jsonb_typeof("participantEmails") = 'array'),
  ADD CONSTRAINT "ResearchExperiment_syntheticPersonas_array" CHECK (jsonb_typeof("syntheticPersonas") = 'array'),
  ADD CONSTRAINT "ResearchExperiment_algorithms_array" CHECK (jsonb_typeof("algorithms") = 'array'),
  ADD CONSTRAINT "ResearchExperiment_publishedAlgorithms_array" CHECK (jsonb_typeof("publishedAlgorithms") = 'array'),
  ADD CONSTRAINT "ResearchExperiment_customProjectFiles_object" CHECK (jsonb_typeof("customProjectFiles") = 'object'),
  ADD CONSTRAINT "ResearchExperiment_preFilterMethods_array" CHECK (jsonb_typeof("preFilterMethods") = 'array'),
  ADD CONSTRAINT "ResearchExperiment_postFilterMethods_array" CHECK (jsonb_typeof("postFilterMethods") = 'array'),
  ADD CONSTRAINT "ResearchExperiment_feedbackTypes_array" CHECK (jsonb_typeof("feedbackTypes") = 'array'),
  ADD CONSTRAINT "ResearchExperiment_questions_array" CHECK (jsonb_typeof("questions") = 'array');

-- "No value" is SQL NULL, never JSON null.
ALTER TABLE "ResearchExperimentVideo"
  ADD CONSTRAINT "ResearchExperimentVideo_metadataJson_not_json_null" CHECK (jsonb_typeof("metadataJson") <> 'null');

ALTER TABLE "ResearchExperimentSyntheticLlmCall"
  ADD CONSTRAINT "ResearchExperimentSyntheticLlmCall_parsedAnswer_not_json_null" CHECK (jsonb_typeof("parsedAnswer") <> 'null');

ALTER TABLE "ResearchExperimentRankingEvent"
  ADD CONSTRAINT "ResearchExperimentRankingEvent_candidateCount_nonnegative" CHECK ("candidateCount" >= 0),
  ADD CONSTRAINT "ResearchExperimentRankingEvent_returnedCount_nonnegative" CHECK ("returnedCount" >= 0),
  ADD CONSTRAINT "ResearchExperimentRankingEvent_latencyMs_nonnegative" CHECK ("latencyMs" >= 0),
  ADD CONSTRAINT "ResearchExperimentRankingEvent_warnings_array" CHECK (jsonb_typeof("warnings") = 'array');

ALTER TABLE "ResearchEnvironment"
  ADD CONSTRAINT "ResearchEnvironment_sizeBytes_nonnegative" CHECK ("sizeBytes" >= 0),
  ADD CONSTRAINT "ResearchEnvironment_packages_array" CHECK (jsonb_typeof("packages") = 'array');

ALTER TABLE "ResearchComputeUsage"
  ADD CONSTRAINT "ResearchComputeUsage_cpuMs_nonnegative" CHECK ("cpuMs" >= 0);

-- ---------------------------------------------------------------------------
-- Indexes
-- ---------------------------------------------------------------------------
-- Related videos: tag overlap (`tags && ARRAY[…]`).
CREATE INDEX "Video_tags_idx" ON "Video" USING GIN ("tags");

-- Search: ILIKE '%…%' on every scanned column (searchVideos()).
CREATE INDEX "Video_title_trgm_idx" ON "Video" USING GIN ("title" gin_trgm_ops);
CREATE INDEX "Video_description_trgm_idx" ON "Video" USING GIN ("description" gin_trgm_ops);
CREATE INDEX "User_displayName_trgm_idx" ON "User" USING GIN ("displayName" gin_trgm_ops);
CREATE INDEX "User_handle_trgm_idx" ON "User" USING GIN ("handle" gin_trgm_ops);

-- Tag search matches the comma-joined tags (the former column's text), so a
-- query spanning two tags behaves as before. array_to_string() is STABLE; for
-- text[] it is immutable, which this wrapper declares so it can be indexed.
CREATE FUNCTION video_tags_text(tags TEXT[]) RETURNS TEXT
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT array_to_string(tags, ',')
$$;
CREATE INDEX "Video_tags_text_trgm_idx" ON "Video" USING GIN (video_tags_text("tags") gin_trgm_ops);

-- ---------------------------------------------------------------------------
-- Drop the migration helpers
-- ---------------------------------------------------------------------------
DROP FUNCTION "_yeh_normalize_tags"(text);
DROP FUNCTION "_yeh_jsonb_or"(text, text, jsonb);
DROP FUNCTION "_yeh_try_jsonb"(text);
