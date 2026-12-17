-- AI-OPS-B1 — Open Ops private AI conversations.
--
-- Additive only: creates two new tables and two enums. No existing table is
-- altered or backfilled because both assistant tables start empty.
--
-- Prisma does not model CHECK constraints, so the database-level shape rules
-- (title/content bounds, sequence positivity, role/status/response consistency)
-- are expressed as SQL constraints below.

-- CreateEnum
CREATE TYPE "AssistantMessageRole" AS ENUM ('USER', 'ASSISTANT');

-- CreateEnum
CREATE TYPE "AssistantAnswerStatus" AS ENUM ('ANSWERED', 'NEEDS_CLARIFICATION', 'UNSUPPORTED');

-- CreateTable
CREATE TABLE "assistant_conversation" (
    "id" TEXT NOT NULL,
    "public_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "ownerId" TEXT NOT NULL,
    "title" VARCHAR(80) NOT NULL,
    "sequenceCounter" INTEGER NOT NULL DEFAULT 0,
    "lastMessageAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "assistant_conversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assistant_message" (
    "id" TEXT NOT NULL,
    "public_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "conversationId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "role" "AssistantMessageRole" NOT NULL,
    "content" TEXT NOT NULL,
    "answerStatus" "AssistantAnswerStatus",
    "response" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assistant_message_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "assistant_conversation_public_id_key" ON "assistant_conversation"("public_id");

-- CreateIndex
CREATE INDEX "assistant_conversation_ownerId_updatedAt_idx" ON "assistant_conversation"("ownerId", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "assistant_message_public_id_key" ON "assistant_message"("public_id");

-- CreateIndex
CREATE INDEX "assistant_message_conversationId_createdAt_idx" ON "assistant_message"("conversationId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "assistant_message_conversationId_sequence_key" ON "assistant_message"("conversationId", "sequence");

-- AddForeignKey
ALTER TABLE "assistant_conversation" ADD CONSTRAINT "assistant_conversation_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assistant_message" ADD CONSTRAINT "assistant_message_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "assistant_conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AI-OPS-B1 shape constraints.

ALTER TABLE "assistant_conversation"
ADD CONSTRAINT "assistant_conversation_title_check"
CHECK (length(btrim("title")) BETWEEN 1 AND 80);

ALTER TABLE "assistant_conversation"
ADD CONSTRAINT "assistant_conversation_sequence_counter_check"
CHECK ("sequenceCounter" >= 0);

ALTER TABLE "assistant_message"
ADD CONSTRAINT "assistant_message_sequence_check"
CHECK ("sequence" > 0);

ALTER TABLE "assistant_message"
ADD CONSTRAINT "assistant_message_content_check"
CHECK (length(btrim("content")) > 0);

ALTER TABLE "assistant_message"
ADD CONSTRAINT "assistant_message_role_payload_check"
CHECK (
  ("role" = 'USER' AND "answerStatus" IS NULL AND "response" IS NULL)
  OR ("role" = 'ASSISTANT' AND "answerStatus" IS NOT NULL AND "response" IS NOT NULL)
);
