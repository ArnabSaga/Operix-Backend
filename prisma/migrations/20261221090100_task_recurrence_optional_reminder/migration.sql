-- TASK-WORKFLOW-F1: recurring reminders can be explicitly disabled.
-- NULL means no reminder is scheduled for future occurrences. Existing rows
-- keep their stored lead time.

ALTER TABLE "task_recurrence"
  ALTER COLUMN "reminderLeadMinutes" DROP DEFAULT,
  ALTER COLUMN "reminderLeadMinutes" DROP NOT NULL;
