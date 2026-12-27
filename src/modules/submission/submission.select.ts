import type { Prisma } from '../../../generated/prisma/client.js';

export const submissionSelect = {
  id: true,
  publicId: true,
  taskId: true,
  submittedById: true,
  task: { select: { publicId: true, title: true } },
  submittedBy: {
    select: {
      publicId: true,
      name: true,
      role: true,
      employeeId: true,
      designation: true,
    },
  },
  version: true,
  editRevision: true,
  submissionText: true,
  submittedAt: true,
  createdAt: true,
  updatedAt: true,
  lastEditedBy: {
    select: { publicId: true, name: true },
  },
  attachments: {
    select: {
      id: true,
      file: {
        select: {
          id: true,
          publicId: true,
          originalName: true,
          mimeType: true,
          sizeBytes: true,
          uploadedById: true,
          uploadedBy: { select: { publicId: true, name: true } },
          createdAt: true,
        },
      },
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  },
  reviews: {
    orderBy: [{ reviewedAt: 'desc' }, { id: 'desc' }],
    take: 1,
    select: {
      action: true,
      reviewedAt: true,
      reviewer: { select: { publicId: true, name: true } },
    },
  },
} satisfies Prisma.TaskSubmissionSelect;
