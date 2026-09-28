-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "avatarColor" TEXT NOT NULL,
    "accountType" TEXT NOT NULL DEFAULT 'researcher',
    "authVersion" INTEGER NOT NULL DEFAULT 0,
    "storageUsedBytes" BIGINT NOT NULL DEFAULT 0,
    "subscriberCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PublishedRecommenderAlgorithm" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "contractVersion" TEXT NOT NULL DEFAULT 'candidate-context-v1',
    "latestVersion" INTEGER NOT NULL DEFAULT 1,
    "published" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PublishedRecommenderAlgorithm_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PublishedRecommenderAlgorithmVersion" (
    "publicationId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "authorDisplayName" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "checksum" TEXT NOT NULL,
    "contractVersion" TEXT NOT NULL DEFAULT 'candidate-context-v1',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PublishedRecommenderAlgorithmVersion_pkey" PRIMARY KEY ("publicationId","version")
);

-- CreateTable
CREATE TABLE "RefreshToken" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RefreshToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Video" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "tags" TEXT NOT NULL DEFAULT '',
    "visibility" TEXT NOT NULL DEFAULT 'public',
    "filePath" TEXT NOT NULL,
    "thumbPath" TEXT,
    "mimeType" TEXT NOT NULL,
    "fileSize" INTEGER NOT NULL,
    "durationSec" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "viewCount" INTEGER NOT NULL DEFAULT 0,
    "likeCount" INTEGER NOT NULL DEFAULT 0,
    "dislikeCount" INTEGER NOT NULL DEFAULT 0,
    "commentCount" INTEGER NOT NULL DEFAULT 0,
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Video_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VideoReaction" (
    "userId" TEXT NOT NULL,
    "videoId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VideoReaction_pkey" PRIMARY KEY ("userId","videoId")
);

-- CreateTable
CREATE TABLE "VideoView" (
    "videoId" TEXT NOT NULL,
    "viewerKey" TEXT NOT NULL,
    "bucket" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VideoView_pkey" PRIMARY KEY ("videoId","viewerKey","bucket")
);

-- CreateTable
CREATE TABLE "Comment" (
    "id" TEXT NOT NULL,
    "videoId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "parentId" TEXT,
    "text" TEXT NOT NULL,
    "likeCount" INTEGER NOT NULL DEFAULT 0,
    "replyCount" INTEGER NOT NULL DEFAULT 0,
    "edited" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Comment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommentLike" (
    "userId" TEXT NOT NULL,
    "commentId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommentLike_pkey" PRIMARY KEY ("userId","commentId")
);

-- CreateTable
CREATE TABLE "Subscription" (
    "subscriberId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Subscription_pkey" PRIMARY KEY ("subscriberId","channelId")
);

-- CreateTable
CREATE TABLE "WatchHistory" (
    "userId" TEXT NOT NULL,
    "videoId" TEXT NOT NULL,
    "watchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WatchHistory_pkey" PRIMARY KEY ("userId","videoId")
);

-- CreateTable
CREATE TABLE "ResearchExperiment" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "experimentPurpose" TEXT NOT NULL DEFAULT 'recommender',
    "trainingVideoSelection" TEXT NOT NULL DEFAULT 'random',
    "trainingVideoIds" TEXT NOT NULL DEFAULT '',
    "participantInstructions" TEXT NOT NULL DEFAULT '',
    "datasetMode" TEXT NOT NULL,
    "datasetName" TEXT NOT NULL,
    "videoIds" TEXT NOT NULL DEFAULT '',
    "importedInteractions" TEXT NOT NULL DEFAULT '',
    "metadata" TEXT NOT NULL DEFAULT '',
    "videoFormat" TEXT NOT NULL,
    "userIds" TEXT NOT NULL DEFAULT '',
    "participantMode" TEXT NOT NULL DEFAULT 'openCode',
    "participantEmails" TEXT NOT NULL DEFAULT '[]',
    "syntheticUsers" BOOLEAN NOT NULL DEFAULT false,
    "openRouterModel" TEXT NOT NULL DEFAULT '',
    "syntheticPersonas" TEXT NOT NULL DEFAULT '[]',
    "syntheticSystemPrompt" TEXT NOT NULL DEFAULT '',
    "syntheticChoicePrompt" TEXT NOT NULL DEFAULT '',
    "syntheticDecisionPrompt" TEXT NOT NULL DEFAULT '',
    "syntheticQuestionnairePrompt" TEXT NOT NULL DEFAULT '',
    "syntheticPromptVersion" INTEGER NOT NULL DEFAULT 1,
    "syntheticRunStatus" TEXT NOT NULL DEFAULT 'idle',
    "syntheticRunCompleted" INTEGER NOT NULL DEFAULT 0,
    "syntheticRunTotal" INTEGER NOT NULL DEFAULT 0,
    "syntheticRunError" TEXT NOT NULL DEFAULT '',
    "syntheticRunLeaseId" TEXT NOT NULL DEFAULT '',
    "syntheticRunHeartbeatAt" TIMESTAMP(3),
    "algorithms" TEXT NOT NULL DEFAULT '[]',
    "publishedAlgorithms" TEXT NOT NULL DEFAULT '[]',
    "algorithmAssignmentMode" TEXT NOT NULL DEFAULT 'roundRobin',
    "nextAssignmentIndex" INTEGER NOT NULL DEFAULT 0,
    "customAlgorithmName" TEXT NOT NULL DEFAULT '',
    "customAlgorithmCode" TEXT NOT NULL DEFAULT '',
    "customAlgorithmMode" TEXT NOT NULL DEFAULT 'function',
    "customProjectFiles" TEXT NOT NULL DEFAULT '{}',
    "customProjectEnvironmentId" TEXT NOT NULL DEFAULT '',
    "preFilterMethods" TEXT NOT NULL DEFAULT '[]',
    "postFilterMethods" TEXT NOT NULL DEFAULT '[]',
    "customPreFilterName" TEXT NOT NULL DEFAULT '',
    "customPreFilterCode" TEXT NOT NULL DEFAULT '',
    "customPostFilterName" TEXT NOT NULL DEFAULT '',
    "customPostFilterCode" TEXT NOT NULL DEFAULT '',
    "shareAlgorithm" BOOLEAN NOT NULL DEFAULT false,
    "trainBeforeStart" BOOLEAN NOT NULL DEFAULT false,
    "warmupInteractions" INTEGER NOT NULL DEFAULT 0,
    "warmupVideoIds" TEXT NOT NULL DEFAULT '',
    "warmupMinWatchSeconds" INTEGER NOT NULL DEFAULT 5,
    "feedbackTypes" TEXT NOT NULL DEFAULT '[]',
    "interactionDepth" INTEGER NOT NULL DEFAULT 20,
    "recommendationLimit" INTEGER NOT NULL DEFAULT 20,
    "endFormEnabled" BOOLEAN NOT NULL DEFAULT false,
    "questions" TEXT NOT NULL DEFAULT '[]',
    "shareData" BOOLEAN NOT NULL DEFAULT false,
    "participantCount" INTEGER NOT NULL DEFAULT 0,
    "syncVersion" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "syncedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ResearchExperiment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResearchExperimentInvitation" (
    "id" TEXT NOT NULL,
    "experimentId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "participantId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "issuedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "deliveryStatus" TEXT NOT NULL DEFAULT '',
    "deliveryError" TEXT NOT NULL DEFAULT '',
    "sentAt" TIMESTAMP(3),
    "acceptedAt" TIMESTAMP(3),
    "acceptedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ResearchExperimentInvitation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResearchExperimentVideo" (
    "experimentId" TEXT NOT NULL,
    "videoId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "providerUrl" TEXT NOT NULL DEFAULT '',
    "thumbnailUrl" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "channelTitle" TEXT NOT NULL DEFAULT '',
    "publishedAt" TEXT NOT NULL DEFAULT '',
    "durationSeconds" INTEGER NOT NULL DEFAULT 0,
    "viewCount" TEXT NOT NULL DEFAULT '',
    "likeCount" TEXT NOT NULL DEFAULT '',
    "commentCount" TEXT NOT NULL DEFAULT '',
    "tags" TEXT NOT NULL DEFAULT '',
    "metadataJson" TEXT NOT NULL DEFAULT '',
    "enrichmentStatus" TEXT NOT NULL DEFAULT 'pending',
    "enrichedAt" TEXT NOT NULL DEFAULT '',
    "enrichmentError" TEXT NOT NULL DEFAULT '',
    "enrichmentClaimId" TEXT NOT NULL DEFAULT '',
    "enrichmentClaimedAt" TIMESTAMP(3),
    "datasetName" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "playable" BOOLEAN NOT NULL,

    CONSTRAINT "ResearchExperimentVideo_pkey" PRIMARY KEY ("experimentId","videoId")
);

-- CreateTable
CREATE TABLE "ResearchExperimentUser" (
    "experimentId" TEXT NOT NULL,
    "participantId" TEXT NOT NULL,
    "accountId" TEXT,
    "source" TEXT NOT NULL,
    "profile" TEXT NOT NULL,
    "contactAgain" BOOLEAN NOT NULL,
    "algorithmId" TEXT NOT NULL,
    "assignmentSource" TEXT NOT NULL,
    "joinedAt" TEXT NOT NULL,

    CONSTRAINT "ResearchExperimentUser_pkey" PRIMARY KEY ("experimentId","participantId")
);

-- CreateTable
CREATE TABLE "ResearchExperimentInteraction" (
    "experimentId" TEXT NOT NULL,
    "interactionId" TEXT NOT NULL,
    "participantId" TEXT NOT NULL,
    "videoId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "rating" TEXT NOT NULL,
    "liked" TEXT NOT NULL,
    "watchTimeMs" TEXT NOT NULL,
    "algorithmId" TEXT NOT NULL,
    "rank" TEXT NOT NULL,
    "recommendationSetId" TEXT NOT NULL,
    "recommendedVideoIds" TEXT NOT NULL,
    "recommendationLatencyMs" TEXT NOT NULL,
    "textFeedback" TEXT NOT NULL,
    "createdAt" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "metadata" TEXT NOT NULL,

    CONSTRAINT "ResearchExperimentInteraction_pkey" PRIMARY KEY ("experimentId","interactionId")
);

-- CreateTable
CREATE TABLE "ResearchExperimentAlgorithm" (
    "experimentId" TEXT NOT NULL,
    "algorithmId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "shared" BOOLEAN NOT NULL,
    "trainBeforeStart" BOOLEAN NOT NULL,
    "warmupInteractions" INTEGER NOT NULL,

    CONSTRAINT "ResearchExperimentAlgorithm_pkey" PRIMARY KEY ("experimentId","algorithmId")
);

-- CreateTable
CREATE TABLE "ResearchExperimentFeedbackQuestion" (
    "experimentId" TEXT NOT NULL,
    "questionId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "ResearchExperimentFeedbackQuestion_pkey" PRIMARY KEY ("experimentId","questionId")
);

-- CreateTable
CREATE TABLE "ResearchExperimentQuestionnaireResponse" (
    "experimentId" TEXT NOT NULL,
    "participantId" TEXT NOT NULL,
    "questionId" TEXT NOT NULL,
    "questionText" TEXT NOT NULL,
    "questionType" TEXT NOT NULL,
    "answerText" TEXT NOT NULL,
    "answerValue" INTEGER,
    "submissionId" TEXT NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ResearchExperimentQuestionnaireResponse_pkey" PRIMARY KEY ("experimentId","participantId","questionId")
);

-- CreateTable
CREATE TABLE "ResearchExperimentSyntheticLlmCall" (
    "experimentId" TEXT NOT NULL,
    "callId" TEXT NOT NULL,
    "participantId" TEXT NOT NULL,
    "personaId" TEXT NOT NULL,
    "personaName" TEXT NOT NULL,
    "personaRun" INTEGER NOT NULL,
    "callType" TEXT NOT NULL,
    "phase" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "videoId" TEXT NOT NULL,
    "recommendationSetId" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "systemPrompt" TEXT NOT NULL,
    "userPrompt" TEXT NOT NULL,
    "rawAnswer" TEXT NOT NULL,
    "parsedAnswer" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "error" TEXT NOT NULL,
    "latencyMs" INTEGER NOT NULL,
    "resultStatus" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ResearchExperimentSyntheticLlmCall_pkey" PRIMARY KEY ("experimentId","callId")
);

-- CreateTable
CREATE TABLE "ResearchExperimentRankingEvent" (
    "id" TEXT NOT NULL,
    "experimentId" TEXT NOT NULL,
    "participantId" TEXT NOT NULL,
    "algorithmId" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "reason" TEXT NOT NULL DEFAULT '',
    "warnings" TEXT NOT NULL DEFAULT '[]',
    "candidateCount" INTEGER NOT NULL,
    "returnedCount" INTEGER NOT NULL,
    "latencyMs" INTEGER NOT NULL,
    "source" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ResearchExperimentRankingEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResearchEnvironment" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "baseId" TEXT NOT NULL,
    "requirements" TEXT NOT NULL,
    "requirementsHash" TEXT NOT NULL,
    "imageTag" TEXT NOT NULL DEFAULT '',
    "buildId" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'building',
    "sizeBytes" BIGINT NOT NULL DEFAULT 0,
    "packages" TEXT NOT NULL DEFAULT '[]',
    "error" TEXT NOT NULL DEFAULT '',
    "log" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "lastUsedAt" TIMESTAMP(3),
    "refreshedAt" TIMESTAMP(3),

    CONSTRAINT "ResearchEnvironment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResearchComputeUsage" (
    "ownerId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "cpuMs" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ResearchComputeUsage_pkey" PRIMARY KEY ("ownerId","day")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "User_handle_key" ON "User"("handle");

-- CreateIndex
CREATE INDEX "PublishedRecommenderAlgorithm_published_updatedAt_id_idx" ON "PublishedRecommenderAlgorithm"("published", "updatedAt" DESC, "id");

-- CreateIndex
CREATE INDEX "PublishedRecommenderAlgorithm_ownerId_updatedAt_idx" ON "PublishedRecommenderAlgorithm"("ownerId", "updatedAt" DESC);

-- CreateIndex
CREATE INDEX "PublishedRecommenderAlgorithmVersion_publicationId_createdA_idx" ON "PublishedRecommenderAlgorithmVersion"("publicationId", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "RefreshToken_tokenHash_key" ON "RefreshToken"("tokenHash");

-- CreateIndex
CREATE INDEX "RefreshToken_userId_idx" ON "RefreshToken"("userId");

-- CreateIndex
CREATE INDEX "RefreshToken_expiresAt_idx" ON "RefreshToken"("expiresAt");

-- CreateIndex
CREATE INDEX "Video_visibility_publishedAt_id_idx" ON "Video"("visibility", "publishedAt" DESC, "id");

-- CreateIndex
CREATE INDEX "Video_visibility_viewCount_id_idx" ON "Video"("visibility", "viewCount" DESC, "id");

-- CreateIndex
CREATE INDEX "Video_ownerId_publishedAt_idx" ON "Video"("ownerId", "publishedAt" DESC);

-- CreateIndex
CREATE INDEX "VideoReaction_videoId_idx" ON "VideoReaction"("videoId");

-- CreateIndex
CREATE INDEX "VideoReaction_userId_type_createdAt_idx" ON "VideoReaction"("userId", "type", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "VideoView_createdAt_idx" ON "VideoView"("createdAt");

-- CreateIndex
CREATE INDEX "Comment_videoId_parentId_createdAt_idx" ON "Comment"("videoId", "parentId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "Comment_videoId_parentId_likeCount_idx" ON "Comment"("videoId", "parentId", "likeCount" DESC);

-- CreateIndex
CREATE INDEX "Comment_parentId_createdAt_idx" ON "Comment"("parentId", "createdAt");

-- CreateIndex
CREATE INDEX "CommentLike_commentId_idx" ON "CommentLike"("commentId");

-- CreateIndex
CREATE INDEX "Subscription_channelId_idx" ON "Subscription"("channelId");

-- CreateIndex
CREATE INDEX "Subscription_subscriberId_createdAt_idx" ON "Subscription"("subscriberId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "WatchHistory_userId_watchedAt_idx" ON "WatchHistory"("userId", "watchedAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "ResearchExperiment_code_key" ON "ResearchExperiment"("code");

-- CreateIndex
CREATE INDEX "ResearchExperiment_ownerId_updatedAt_idx" ON "ResearchExperiment"("ownerId", "updatedAt" DESC);

-- CreateIndex
CREATE INDEX "ResearchExperiment_shareData_updatedAt_idx" ON "ResearchExperiment"("shareData", "updatedAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "ResearchExperimentInvitation_tokenHash_key" ON "ResearchExperimentInvitation"("tokenHash");

-- CreateIndex
CREATE INDEX "ResearchExperimentInvitation_experimentId_sentAt_idx" ON "ResearchExperimentInvitation"("experimentId", "sentAt");

-- CreateIndex
CREATE INDEX "ResearchExperimentInvitation_acceptedByUserId_idx" ON "ResearchExperimentInvitation"("acceptedByUserId");

-- CreateIndex
CREATE UNIQUE INDEX "ResearchExperimentInvitation_experimentId_email_key" ON "ResearchExperimentInvitation"("experimentId", "email");

-- CreateIndex
CREATE INDEX "ResearchExperimentVideo_experimentId_position_idx" ON "ResearchExperimentVideo"("experimentId", "position");

-- CreateIndex
CREATE INDEX "ResearchExperimentVideo_experimentId_enrichmentStatus_idx" ON "ResearchExperimentVideo"("experimentId", "enrichmentStatus");

-- CreateIndex
CREATE INDEX "ResearchExperimentVideo_enrichmentStatus_enrichmentClaimedA_idx" ON "ResearchExperimentVideo"("enrichmentStatus", "enrichmentClaimedAt");

-- CreateIndex
CREATE INDEX "ResearchExperimentUser_experimentId_algorithmId_idx" ON "ResearchExperimentUser"("experimentId", "algorithmId");

-- CreateIndex
CREATE UNIQUE INDEX "ResearchExperimentUser_experimentId_accountId_key" ON "ResearchExperimentUser"("experimentId", "accountId");

-- CreateIndex
CREATE INDEX "ResearchExperimentInteraction_experimentId_participantId_idx" ON "ResearchExperimentInteraction"("experimentId", "participantId");

-- CreateIndex
CREATE INDEX "ResearchExperimentInteraction_experimentId_videoId_idx" ON "ResearchExperimentInteraction"("experimentId", "videoId");

-- CreateIndex
CREATE INDEX "ResearchExperimentInteraction_experimentId_eventType_idx" ON "ResearchExperimentInteraction"("experimentId", "eventType");

-- CreateIndex
CREATE INDEX "ResearchExperimentInteraction_experimentId_algorithmId_idx" ON "ResearchExperimentInteraction"("experimentId", "algorithmId");

-- CreateIndex
CREATE INDEX "ResearchExperimentFeedbackQuestion_experimentId_position_idx" ON "ResearchExperimentFeedbackQuestion"("experimentId", "position");

-- CreateIndex
CREATE INDEX "ResearchExperimentQuestionnaireResponse_experimentId_partic_idx" ON "ResearchExperimentQuestionnaireResponse"("experimentId", "participantId");

-- CreateIndex
CREATE INDEX "ResearchExperimentQuestionnaireResponse_experimentId_questi_idx" ON "ResearchExperimentQuestionnaireResponse"("experimentId", "questionId");

-- CreateIndex
CREATE INDEX "ResearchExperimentQuestionnaireResponse_experimentId_submis_idx" ON "ResearchExperimentQuestionnaireResponse"("experimentId", "submissionId");

-- CreateIndex
CREATE INDEX "ResearchExperimentSyntheticLlmCall_experimentId_participant_idx" ON "ResearchExperimentSyntheticLlmCall"("experimentId", "participantId");

-- CreateIndex
CREATE INDEX "ResearchExperimentSyntheticLlmCall_experimentId_callType_idx" ON "ResearchExperimentSyntheticLlmCall"("experimentId", "callType");

-- CreateIndex
CREATE INDEX "ResearchExperimentSyntheticLlmCall_experimentId_status_idx" ON "ResearchExperimentSyntheticLlmCall"("experimentId", "status");

-- CreateIndex
CREATE INDEX "ResearchExperimentSyntheticLlmCall_experimentId_createdAt_idx" ON "ResearchExperimentSyntheticLlmCall"("experimentId", "createdAt");

-- CreateIndex
CREATE INDEX "ResearchExperimentRankingEvent_experimentId_createdAt_idx" ON "ResearchExperimentRankingEvent"("experimentId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "ResearchExperimentRankingEvent_experimentId_participantId_idx" ON "ResearchExperimentRankingEvent"("experimentId", "participantId");

-- CreateIndex
CREATE INDEX "ResearchEnvironment_ownerId_createdAt_idx" ON "ResearchEnvironment"("ownerId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "ResearchEnvironment_imageTag_idx" ON "ResearchEnvironment"("imageTag");

-- CreateIndex
CREATE INDEX "ResearchEnvironment_status_updatedAt_idx" ON "ResearchEnvironment"("status", "updatedAt");

-- AddForeignKey
ALTER TABLE "PublishedRecommenderAlgorithm" ADD CONSTRAINT "PublishedRecommenderAlgorithm_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PublishedRecommenderAlgorithmVersion" ADD CONSTRAINT "PublishedRecommenderAlgorithmVersion_publicationId_fkey" FOREIGN KEY ("publicationId") REFERENCES "PublishedRecommenderAlgorithm"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefreshToken" ADD CONSTRAINT "RefreshToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Video" ADD CONSTRAINT "Video_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VideoReaction" ADD CONSTRAINT "VideoReaction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VideoReaction" ADD CONSTRAINT "VideoReaction_videoId_fkey" FOREIGN KEY ("videoId") REFERENCES "Video"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VideoView" ADD CONSTRAINT "VideoView_videoId_fkey" FOREIGN KEY ("videoId") REFERENCES "Video"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Comment" ADD CONSTRAINT "Comment_videoId_fkey" FOREIGN KEY ("videoId") REFERENCES "Video"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Comment" ADD CONSTRAINT "Comment_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Comment" ADD CONSTRAINT "Comment_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Comment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommentLike" ADD CONSTRAINT "CommentLike_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommentLike" ADD CONSTRAINT "CommentLike_commentId_fkey" FOREIGN KEY ("commentId") REFERENCES "Comment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_subscriberId_fkey" FOREIGN KEY ("subscriberId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WatchHistory" ADD CONSTRAINT "WatchHistory_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WatchHistory" ADD CONSTRAINT "WatchHistory_videoId_fkey" FOREIGN KEY ("videoId") REFERENCES "Video"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchExperiment" ADD CONSTRAINT "ResearchExperiment_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchExperimentInvitation" ADD CONSTRAINT "ResearchExperimentInvitation_experimentId_fkey" FOREIGN KEY ("experimentId") REFERENCES "ResearchExperiment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchExperimentVideo" ADD CONSTRAINT "ResearchExperimentVideo_experimentId_fkey" FOREIGN KEY ("experimentId") REFERENCES "ResearchExperiment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchExperimentUser" ADD CONSTRAINT "ResearchExperimentUser_experimentId_fkey" FOREIGN KEY ("experimentId") REFERENCES "ResearchExperiment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchExperimentUser" ADD CONSTRAINT "ResearchExperimentUser_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchExperimentInteraction" ADD CONSTRAINT "ResearchExperimentInteraction_experimentId_fkey" FOREIGN KEY ("experimentId") REFERENCES "ResearchExperiment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchExperimentAlgorithm" ADD CONSTRAINT "ResearchExperimentAlgorithm_experimentId_fkey" FOREIGN KEY ("experimentId") REFERENCES "ResearchExperiment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchExperimentFeedbackQuestion" ADD CONSTRAINT "ResearchExperimentFeedbackQuestion_experimentId_fkey" FOREIGN KEY ("experimentId") REFERENCES "ResearchExperiment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchExperimentQuestionnaireResponse" ADD CONSTRAINT "ResearchExperimentQuestionnaireResponse_experimentId_fkey" FOREIGN KEY ("experimentId") REFERENCES "ResearchExperiment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchExperimentSyntheticLlmCall" ADD CONSTRAINT "ResearchExperimentSyntheticLlmCall_experimentId_fkey" FOREIGN KEY ("experimentId") REFERENCES "ResearchExperiment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchExperimentRankingEvent" ADD CONSTRAINT "ResearchExperimentRankingEvent_experimentId_fkey" FOREIGN KEY ("experimentId") REFERENCES "ResearchExperiment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchEnvironment" ADD CONSTRAINT "ResearchEnvironment_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchComputeUsage" ADD CONSTRAINT "ResearchComputeUsage_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

