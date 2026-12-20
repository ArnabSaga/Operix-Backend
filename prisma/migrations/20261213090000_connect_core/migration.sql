-- CONNECT-B1 — Operix Connect V1 messaging foundation.
--
-- Creates the seven Connect tables, their enums, foreign keys and core
-- indexes. Additive only: no existing table is altered and no backfill is
-- required because every Connect table starts empty.
--
-- Two integrity rules are expressed as SQL because Prisma cannot model them:
--   1. a canonical DM pair is unique regardless of insertion order
--      (`chat_conversation_direct_pair_key`), and
--   2. table-shape CHECK constraints (conversation/channel consistency and
--      text bounds).
--
-- Cross-table invariants that a row constraint cannot prove (a DIRECT
-- conversation has exactly two matching participants, a CHANNEL conversation
-- owns exactly one channel row) are enforced by the CONNECT-B2 transaction.

-- CreateEnum
CREATE TYPE "ChatConversationType" AS ENUM ('DIRECT', 'CHANNEL');

-- CreateEnum
CREATE TYPE "ChatChannelVisibility" AS ENUM ('ORGANIZATION', 'TEAM', 'PRIVATE');

-- CreateEnum
CREATE TYPE "ChatParticipantRole" AS ENUM ('ADMIN', 'MEMBER');

-- CreateEnum
CREATE TYPE "ChatPresenceVisibility" AS ENUM ('EVERYONE', 'NOBODY');

-- CreateTable
CREATE TABLE "chat_conversation" (
    "id" TEXT NOT NULL,
    "public_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "type" "ChatConversationType" NOT NULL,
    "directUserOneId" TEXT,
    "directUserTwoId" TEXT,
    "sequenceCounter" BIGINT NOT NULL DEFAULT 0,
    "lastMessageAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "chat_conversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_channel" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "conversationType" "ChatConversationType" NOT NULL DEFAULT 'CHANNEL',
    "name" VARCHAR(80) NOT NULL,
    "description" VARCHAR(500),
    "visibility" "ChatChannelVisibility" NOT NULL,
    "teamId" TEXT,
    "ownerId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "chat_channel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_participant" (
    "conversationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" "ChatParticipantRole" NOT NULL DEFAULT 'MEMBER',
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_participant_pkey" PRIMARY KEY ("conversationId","userId")
);

-- CreateTable
CREATE TABLE "chat_message" (
    "id" TEXT NOT NULL,
    "public_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "conversationId" TEXT NOT NULL,
    "sequence" BIGINT NOT NULL,
    "authorId" TEXT NOT NULL,
    "body" VARCHAR(4000) NOT NULL,
    "clientMessageId" VARCHAR(100),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_message_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_reaction" (
    "messageId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "emoji" VARCHAR(64) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_reaction_pkey" PRIMARY KEY ("messageId","userId","emoji")
);

-- CreateTable
CREATE TABLE "chat_read_position" (
    "conversationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "lastReadSequence" BIGINT NOT NULL DEFAULT 0,
    "lastReadAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "chat_read_position_pkey" PRIMARY KEY ("conversationId","userId")
);

-- CreateTable
CREATE TABLE "chat_presence" (
    "userId" TEXT NOT NULL,
    "visibility" "ChatPresenceVisibility" NOT NULL DEFAULT 'EVERYONE',
    "lastSeenAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "chat_presence_pkey" PRIMARY KEY ("userId")
);

-- CreateIndex
CREATE UNIQUE INDEX "chat_conversation_public_id_key" ON "chat_conversation"("public_id");

-- CreateIndex
CREATE INDEX "chat_conversation_lastMessageAt_idx" ON "chat_conversation"("lastMessageAt");

-- CreateIndex
CREATE UNIQUE INDEX "chat_conversation_id_type_key" ON "chat_conversation"("id", "type");

-- CreateIndex
CREATE UNIQUE INDEX "chat_conversation_direct_pair_key" ON "chat_conversation" (LEAST("directUserOneId", "directUserTwoId"), GREATEST("directUserOneId", "directUserTwoId"));

-- CreateIndex
CREATE UNIQUE INDEX "chat_channel_conversationId_key" ON "chat_channel"("conversationId");

-- CreateIndex
CREATE INDEX "chat_channel_visibility_teamId_idx" ON "chat_channel"("visibility", "teamId");

-- CreateIndex
CREATE INDEX "chat_channel_ownerId_idx" ON "chat_channel"("ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "chat_channel_conversationId_conversationType_key" ON "chat_channel"("conversationId", "conversationType");

-- CreateIndex
CREATE INDEX "chat_participant_userId_idx" ON "chat_participant"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "chat_message_public_id_key" ON "chat_message"("public_id");

-- CreateIndex
CREATE INDEX "chat_message_authorId_createdAt_idx" ON "chat_message"("authorId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "chat_message_conversationId_sequence_key" ON "chat_message"("conversationId", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "chat_message_authorId_clientMessageId_key" ON "chat_message"("authorId", "clientMessageId");

-- AddForeignKey
ALTER TABLE "chat_conversation" ADD CONSTRAINT "chat_conversation_directUserOneId_fkey" FOREIGN KEY ("directUserOneId") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_conversation" ADD CONSTRAINT "chat_conversation_directUserTwoId_fkey" FOREIGN KEY ("directUserTwoId") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_channel" ADD CONSTRAINT "chat_channel_conversationId_conversationType_fkey" FOREIGN KEY ("conversationId", "conversationType") REFERENCES "chat_conversation"("id", "type") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_channel" ADD CONSTRAINT "chat_channel_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_channel" ADD CONSTRAINT "chat_channel_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_participant" ADD CONSTRAINT "chat_participant_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "chat_conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_participant" ADD CONSTRAINT "chat_participant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_message" ADD CONSTRAINT "chat_message_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "chat_conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_message" ADD CONSTRAINT "chat_message_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_reaction" ADD CONSTRAINT "chat_reaction_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "chat_message"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_reaction" ADD CONSTRAINT "chat_reaction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_read_position" ADD CONSTRAINT "chat_read_position_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "chat_conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_read_position" ADD CONSTRAINT "chat_read_position_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_presence" ADD CONSTRAINT "chat_presence_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CONNECT-B1 shape constraints. Prisma does not model CHECK constraints, so
-- these are the authoritative database-level shape rules for Connect rows.

ALTER TABLE "chat_conversation"
ADD CONSTRAINT "chat_conversation_direct_pair_members_check"
CHECK (
  ("type" = 'DIRECT' AND "directUserOneId" IS NOT NULL AND "directUserTwoId" IS NOT NULL AND "directUserOneId" <> "directUserTwoId")
  OR ("type" = 'CHANNEL' AND "directUserOneId" IS NULL AND "directUserTwoId" IS NULL)
);

ALTER TABLE "chat_conversation"
ADD CONSTRAINT "chat_conversation_sequence_counter_check"
CHECK ("sequenceCounter" >= 0);

ALTER TABLE "chat_channel"
ADD CONSTRAINT "chat_channel_conversation_type_check"
CHECK ("conversationType" = 'CHANNEL');

ALTER TABLE "chat_channel"
ADD CONSTRAINT "chat_channel_visibility_team_check"
CHECK (
  ("visibility" = 'TEAM' AND "teamId" IS NOT NULL)
  OR ("visibility" IN ('ORGANIZATION', 'PRIVATE') AND "teamId" IS NULL)
);

ALTER TABLE "chat_channel"
ADD CONSTRAINT "chat_channel_name_check"
CHECK (length(btrim("name")) BETWEEN 1 AND 80);

ALTER TABLE "chat_channel"
ADD CONSTRAINT "chat_channel_description_check"
CHECK ("description" IS NULL OR length(btrim("description")) BETWEEN 1 AND 500);

ALTER TABLE "chat_message"
ADD CONSTRAINT "chat_message_body_check"
CHECK (length(btrim("body")) BETWEEN 1 AND 4000);

ALTER TABLE "chat_message"
ADD CONSTRAINT "chat_message_sequence_check"
CHECK ("sequence" > 0);

ALTER TABLE "chat_message"
ADD CONSTRAINT "chat_message_client_message_id_check"
CHECK ("clientMessageId" IS NULL OR length(btrim("clientMessageId")) BETWEEN 1 AND 100);

ALTER TABLE "chat_reaction"
ADD CONSTRAINT "chat_reaction_emoji_check"
CHECK (length(btrim("emoji")) BETWEEN 1 AND 64);

ALTER TABLE "chat_read_position"
ADD CONSTRAINT "chat_read_position_last_read_sequence_check"
CHECK ("lastReadSequence" >= 0);
