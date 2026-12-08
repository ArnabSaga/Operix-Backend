# Task-backed KPI workspace V1

All paths are under `/api/v1`. Active Super Admins can read and configure the
workspace. Active Admins can only read data for Teams they currently administer.
The Member self Performance endpoint is unchanged.

| Request                                                  | Contract                                                                                                                                                                 |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /kpi/workspace?period=YYYY-MM&teamId=<public UUID>` | Both parameters optional. Super Admin without a Team reads the organization scope; Admin without a Team reads the Team scopes they administer, not organization records. |
| `POST /kpi/objectives`                                   | `{ title, taskIds, teamId? }`. One to 100 distinct public Task IDs. A Team objective can link only Tasks in that Team.                                                   |
| `PUT /kpi/targets`                                       | `{ period, metric, target, teamId? }`. Creates or updates the target for that month, metric and scope. Closed months cannot be changed.                                  |

Objective progress uses completed linked Tasks divided by non-cancelled eligible
linked Tasks. With no eligible Tasks, progress is unavailable. Objectives are
live, not monthly snapshots. The workspace returns up to 100 newest objectives
and indicates if additional objectives exist.

Target actuals use completed Tasks by completion timestamp, in the configured
business timezone. `COMPLETED_TASKS` is a count and can measure zero.
`ON_TIME_COMPLETION_RATE` uses only completed Tasks that have a deadline;
completions at the deadline count as on time. No eligible denominator or a
future period yields unavailable. Variance is actual minus target (percentage
points for the rate); attainment is actual divided by target as a percentage.
Monthly attainment shows the percentage of measurable targets met across six
calendar months ending at the selected month, alongside the configured and
measurable counts. The current month is in progress.

Configuration writes emit Activity in the same transaction. Insights and
recommended actions are derived from visible measurements and are advisory
only. They do not call an AI provider or change Tasks or targets automatically.
The Leaderboard continues to use the scoped, fixed-window Top Contributors
endpoint; it does not introduce a personnel KPI score.
