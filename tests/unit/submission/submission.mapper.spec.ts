import { TaskReviewAction } from '../../../generated/prisma/enums';
import { mapSubmissionResponse } from '../../../src/modules/submission/submission.mapper';

const baseDate = new Date('2026-12-23T00:00:00.000Z');

const baseSubmission = {
  id: 'submission-a',
  publicId: 'submission-public-a',
  taskId: 'task-a',
  submittedById: 'member-a',
  task: { publicId: 'task-public-a', title: 'Stock Transfer' },
  submittedBy: null,
  version: 1,
  editRevision: 0,
  submissionText: 'Done',
  submittedAt: baseDate,
  createdAt: baseDate,
  updatedAt: baseDate,
  lastEditedBy: null,
  attachments: [],
};

describe('mapSubmissionResponse file and review metadata', () => {
  it('maps the authoritative Task title independently of submission content', () => {
    const mapped = mapSubmissionResponse({
      ...baseSubmission,
      submissionText: 'Discussion about another task',
      reviews: [],
    });

    expect(mapped.taskTitle).toBe('Stock Transfer');
    expect(mapped.taskTitle).not.toBe(mapped.submissionText);
  });

  it('maps a submission without review to PENDING_REVIEW', () => {
    expect(
      mapSubmissionResponse({ ...baseSubmission, reviews: [] }),
    ).toMatchObject({
      reviewStatus: 'PENDING_REVIEW',
      reviewedAt: null,
      reviewedBy: null,
    });
  });

  it('maps an approval review safely without exposing feedback', () => {
    const mapped = mapSubmissionResponse({
      ...baseSubmission,
      reviews: [
        {
          action: TaskReviewAction.APPROVE,
          reviewedAt: baseDate,
          reviewer: { publicId: 'admin-public-a', name: 'Admin A' },
        },
      ],
    });

    expect(mapped).toMatchObject({
      reviewStatus: 'APPROVED',
      reviewedAt: baseDate,
      reviewedBy: { id: 'admin-public-a', name: 'Admin A' },
    });
    expect(JSON.stringify(mapped)).not.toMatch(/feedback/i);
  });

  it('maps a revision request and preserves attachment metadata for visibility', () => {
    const mapped = mapSubmissionResponse({
      ...baseSubmission,
      attachments: [
        {
          id: 'attachment-a',
          file: {
            id: 'file-internal-a',
            publicId: 'file-public-a',
            originalName: 'Injection Launcher.pptx',
            mimeType:
              'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            sizeBytes: 2048,
            uploadedById: 'member-a',
            uploadedBy: { publicId: 'member-public-a', name: 'Member A' },
            createdAt: baseDate,
          },
        },
      ],
      reviews: [
        {
          action: TaskReviewAction.REQUEST_REVISION,
          reviewedAt: baseDate,
          reviewer: { publicId: 'admin-public-a', name: 'Admin A' },
        },
      ],
    });

    expect(mapped.reviewStatus).toBe('REVISION_REQUESTED');
    expect(mapped.attachments).toEqual([
      {
        file: {
          id: 'file-public-a',
          originalName: 'Injection Launcher.pptx',
          mimeType:
            'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          sizeBytes: 2048,
          uploadedBy: { id: 'member-public-a', name: 'Member A' },
          createdAt: baseDate,
        },
        downloadUrl: '/api/v1/files/file-public-a/download',
      },
    ]);
    expect(JSON.stringify(mapped)).not.toContain('file-internal-a');
  });
});
