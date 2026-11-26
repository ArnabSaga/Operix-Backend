export const taskSelect = {
  id: true,
  publicId: true,
  referenceCode: true,
  title: true,
  description: true,
  remarks: true,
  priority: true,
  status: true,
  scope: true,
  dueAt: true,
  startedAt: true,
  completedAt: true,
  cancelledAt: true,
  completionMode: true,
  completionNote: true,
  allowSelfClaim: true,
  scheduledStartAt: true,
  occurrenceKey: true,
  /**
   * Internal ownership identity. Read by `shouldRedactTask` only. It is never
   * mapped into a response; `mapTaskResponse` continues to emit `publicId`.
   */
  createdById: true,
  team: { select: { publicId: true, name: true, adminId: true } },
  category: { select: { publicId: true } },
  reviewer: {
    select: {
      publicId: true,
      name: true,
      role: true,
      employeeId: true,
      designation: true,
    },
  },
  batch: { select: { publicId: true } },
  createdBy: {
    select: {
      publicId: true,
      name: true,
      role: true,
      employeeId: true,
      designation: true,
    },
  },
  assignments: {
    where: { unassignedAt: null },
    take: 1,
    select: {
      /**
       * Internal responsible identity. Read by `shouldRedactTask` only and
       * never mapped into a response.
       */
      responsibleUserId: true,
      responsibleUser: {
        select: {
          publicId: true,
          name: true,
          role: true,
          employeeId: true,
          designation: true,
        },
      },
    },
  },
  recurrence: {
    select: {
      publicId: true,
      frequency: true,
      nextOccurrenceAt: true,
      reminderLeadMinutes: true,
      distributionLeadMinutes: true,
      isActive: true,
    },
  },
  reminder: {
    select: { status: true, scheduledAt: true, sentAt: true },
  },
  distribution: {
    select: { status: true, scheduledAt: true, sentAt: true },
  },
  createdAt: true,
  updatedAt: true,
} as const;
