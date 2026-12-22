export const adminPromotionRequestSelect = {
  id: true,
  publicId: true,
  requestedRole: true,
  reason: true,
  status: true,
  reviewReason: true,
  decisionAt: true,
  createdAt: true,
  updatedAt: true,
  requester: {
    select: {
      publicId: true,
      name: true,
      email: true,
      employeeId: true,
      designation: true,
      role: true,
      status: true,
      teamMembership: {
        select: {
          team: { select: { publicId: true, name: true } },
        },
      },
    },
  },
  reviewer: { select: { publicId: true, name: true } },
} as const;
