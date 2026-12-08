# Smart schedule switching

Students open **Eligible swap groups** and use their processed schedule as the current schedule. They choose a destination from the dropdown and leave **Smart switch · automatically find a chain** checked to authorize automatic matching. Clearing it retains the existing manual exchange flow.

A smart request waits until a consenting direct exchange or a longer cycle exists. For example, students in Groups 1, 2 and 3 wanting Groups 2, 3 and 1 exchange schedules together. Each student receives one of their selected groups. The matcher drains available cycles repeatedly; a student can request another switch after completion.

The entire chain commits in one database transaction. Students keep their current group until the chain reaches a selected group. Unmatched requests survive browser closure and API restarts. Matching runs immediately on smart submissions and every 15 seconds in the API worker. The page checks queued results every 15 seconds while visible. Withdrawal and the academic term's swap deadline stop consent.

## Integrity

Only active normal-student accounts with published templates and processed, reserved schedules participate. All members of a cycle must share term, major, semester and the exact registered course set. Stored slots must still match the published template, resolve to eligible published offerings, and have no clashes. Stale or incompatible schedules are excluded. Existing registrations, credit snapshots and course flags remain attached to their student.

A cycle permutes existing reserved schedules, so every offering slot retains exactly the same occupancy, including full groups. Schedule versions, request status checks, and a term write serialize concurrent matchers and submissions. A transaction failure rolls back schedules, profiles, request completion and notifications together. A withdrawal racing a match either closes consent first or observes the completed exchange.

Requests from students who have not completed a swap in the term are considered before repeat requests. Within each tier, requests are considered in creation order with an ID tie-breaker. Matching finds cycles deterministically; it does not promise strict FIFO completion or a globally optimal allocation. Only opted-in smart requests participate in automatic chains. Existing manual requests remain available for voluntary direct exchanges.

## Isolated dummy-data demo

Run `npm run demo:smart-swaps`, then open `http://127.0.0.1:3100/`.

The launcher creates a disposable local MongoDB replica set and serves the built Portal. It never uses `MONGODB_URI` or modifies an existing database. Stop with Ctrl+C; data resets at the next start. The initial MongoDB runtime download requires network access. Set `SMART_DEMO_PORT` to use another port.

All accounts use password `SmartDemo123!`:

| Account | Initial state | Try |
| --- | --- | --- |
| smart1@student.guc.edu.eg | Group 1, queued for 2 | Inspect the waiting state and history |
| smart2@student.guc.edu.eg | Group 2, queued for 3 | Inspect the waiting state |
| smart3@student.guc.edu.eg | Group 3 | Request Group 1 to complete the three-way chain |
| smart4@student.guc.edu.eg | Group 4 | Request Group 1 to remain waiting; reload and withdraw |
| smart5@student.guc.edu.eg | Group 5, queued for 6 | Observe Group 5 → 6 after the second chain |
| smart6@student.guc.edu.eg | Group 6, queued for 7 | Observe Group 6 → 7 after the second chain |
| smart7@student.guc.edu.eg | Group 7 | Request Group 5 to complete the second three-way chain |

The demo includes eleven full groups, giving each student ten eligible destinations. Accounts smart5 through smart11 use the same student email domain and password. Compare updated schedules and completion notifications after the chain runs. Students can request another switch after completion.

## Checks

- `npm run test:smart-swaps`: planner stress and real API/replica-set tests, including concurrency and rollback.
- `npm run build`: production frontend build.
- `npx playwright test tests/browser/smart-swaps.spec.mjs`: student-page consent, waiting, persistence, withdrawal, chain completion and narrow-screen checks (build first).

Planner stress cases include a 10,000-student cycle, a 10,000-student non-matching chain, 10,000 requests across 100 groups, and 300 deterministic random queues. The database stress case runs 1,200 students across 12 full groups with four competing matchers.
