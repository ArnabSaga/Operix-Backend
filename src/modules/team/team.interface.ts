import type { PaginationMeta } from '../../shared/pagination/pagination.interface.js';
export interface SafeTeamResponse {
  id: string;
  name: string;
  adminId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface PaginatedTeamResponse {
  data: SafeTeamResponse[];
  meta: PaginationMeta;
}

/**
 * One row of the Teams directory (UI-FIDELITY-P2-B).
 *
 * Every field is an aggregate over the complete authorised population, not a
 * page sample: `memberCount` counts TeamMember rows, `objectiveCount` counts
 * KpiObjective rows, and the task figures come from grouped counts of Task rows
 * in the viewer's scope. `overdueTasks` keeps the canonical derived-overdue rule
 * (`dueAt < now` and status not COMPLETED/CANCELLED); it is never folded into a
 * status count.
 */
export interface TeamDirectoryRow {
  id: string;
  name: string;
  adminId: string;
  adminName: string | null;
  createdAt: Date;
  updatedAt: Date;
  memberCount: number;
  activeTasks: number;
  overdueTasks: number;
  reviewQueueTasks: number;
  revisionRequiredTasks: number;
  objectiveCount: number;
}

export interface TeamDirectoryTotals {
  teamCount: number;
  memberCount: number;
  activeTasks: number;
  overdueTasks: number;
  /** Teams with at least one overdue task. A defined rule, not a score. */
  teamsAtRisk: number;
}

export interface TeamDirectoryResponse {
  scope: 'ORGANIZATION' | 'TEAMS';
  data: TeamDirectoryRow[];
  meta: PaginationMeta;
  totals: TeamDirectoryTotals;
}
