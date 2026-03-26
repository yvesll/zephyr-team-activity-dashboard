# Data Collection & Storage Specification

**Maintenance rule**: Any PR that changes a collection script, type definition, or aggregation logic MUST update this document.

---

## Overview

Data flows through four layers:

```
GitHub Search API + GitHub REST API
  └─▶ collect-daily.ts / collect-open-items.ts          (extract and serialize)
        └─▶ Daily files / open-items.json               (stored on data branch)
        └─▶ snapshots/triage-open-items.json            (current triage snapshot)
              └─▶ aggregate-daily.ts                    (merge and compute activity snapshots)
                    └─▶ public/snapshots/*.json         (served to UI)
```

---

## Collection Scripts

### `scripts/collect-daily.ts`

**Purpose**: Collects activity for 1–2 past UTC calendar days (D-1 and D-2 catch-up).

**GitHub Search queries** (scoped per repo in `GITHUB_REPOS`):
- Closed issues: `is:issue is:closed archived:false sort:updated-desc closed:<date>..<date>`
- Updated PRs: `is:pr archived:false sort:updated-desc updated:<date>..<date>`

**For PRs**: calls `fetchPullRequestDetails` (REST `/repos/{owner}/{repo}/pulls/{number}`) + `fetchPullRequestReviews` for each PR.

**Label extraction**: `(item.labels ?? []).map(l => l.name)` from search result items (no extra API call needed).

**Output**: `public/daily/YYYY-MM-DD.json` (one file per UTC date). Idempotent — skips dates that already have a file.

**Override mode**: `DAILY_OVERRIDE_DATES=2026-03-01,2026-03-02` collects specific dates (backfill).

**Key env vars**:
| Var | Default | Purpose |
|-----|---------|---------|
| `GITHUB_REPOS` | (required) | Comma-separated `org/repo` list |
| `DAILY_OUT_DIR` | `public/` | Output directory |
| `DAILY_DETAIL_LIMIT` | 300 | Max PRs to fetch details for per day |
| `SEARCH_PAGE_LIMIT` | 2 | GitHub Search pages per query |
| `GITHUB_TOKEN` | (required) | Personal access token |

---

### `scripts/collect-open-items.ts`

**Purpose**: Collects all currently open issues and open/draft PRs (no date scope). Overwrites previous snapshot.

**GitHub REST list endpoints**:
- Open issues: `GET /repos/{owner}/{repo}/issues?state=open&sort=updated&direction=desc`
- Open PRs: `GET /repos/{owner}/{repo}/pulls?state=open&sort=updated&direction=desc`

**For PRs**:
- REST list response already includes draft, labels, assignees, requested reviewers, title, body, and head SHA
- Calls `fetchPullRequestReviews` for review-decision rollup
- Calls `fetchCommitCheckSummary` for both legacy `ciStatus` and triage `checksState`

**Label extraction**:
- Raw open-items snapshot stores label names only: `(item.labels ?? []).map(l => l.name)`
- Triage snapshot also stores label color metadata for GitHub-style chips

**Assignee enrichment**:
- Triage snapshot computes assignee option metadata from current assignees plus `upstream_member.csv`
- Current assignees are classified as `team` vs `external`
- Organization/company is sourced from optional roster CSV columns such as `Organization` / `Company` / `Employer`
- When organization is missing, the local seed path currently applies a conservative `NXP Semiconductor` inference for identities containing `nxp`
- Snapshot also emits quick group definitions (for example `All assigned`, `Team`, `External`, `Members`, `Unassigned`)

**Output**:
- `public/open-items.json` — raw current-state records for aggregation
- `public/snapshots/triage-open-items.json` — triage-oriented snapshot for `/triage`

**Key env vars**:
| Var | Default | Purpose |
|-----|---------|---------|
| `GITHUB_REPOS` | (required) | Comma-separated `org/repo` list |
| `OPEN_ITEMS_OUT_DIR` | `public/` | Output directory |
| `DAILY_DETAIL_LIMIT` | 300 | Max PRs to fetch details for |
| `OPEN_ITEMS_PR_STALE_DAYS` | 90 | Skip very old open PRs from detail fetch/write |

---

## Type Definitions

### `src/lib/daily-types.ts`

#### `DailyIssueRecord`
```ts
{
  type: "issue";
  id: number;
  number: number;
  repo: string;           // "org/name"
  title: string;
  url: string;
  author: string;
  assignees: string[];
  state: "open" | "closed";
  createdAt: string;      // ISO
  updatedAt: string;      // ISO
  closedAt: string | null;
  labels?: string[];      // GitHub label names; absent in legacy files collected before this field was added
}
```

#### `DailyPrRecord`
```ts
{
  type: "pr";
  id: number;
  number: number;
  repo: string;
  title: string;
  url: string;
  author: string;
  state: "open" | "closed";
  isDraft: boolean;
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  labels?: string[];      // GitHub label names; absent in legacy files
  assignees?: string[];   // Optional for backward compat with legacy daily files
  requestedReviewers: string[];
  ciStatus?: "success" | "failure" | "pending" | null;  // Only in open-items.json
}
```

### `src/lib/triage-types.ts`

#### `TriagePullRequestRecord`
```ts
{
  type: "pr";
  id: number;
  number: number;
  repo: string;
  title: string;
  url: string;
  author: string;
  assignees: string[];
  requestedReviewers: string[];
  state: "open";
  isDraft: boolean;
  createdAt: string;
  updatedAt: string;
  labels: string[];
  reviewDecision: "changes_requested" | "approved" | "commented" | "none";
  checksState: "passed" | "other";
  searchText: string;  // Lowercased title + body + labels + people
  participants?: Array<{
    login: string;
    displayName: string;
    organization: string | null;   // falls back to "Unknown external" / "Unknown team" when absent
    source: "team" | "external";
    rosterRole: string | null;
    involvementRole: "author" | "assignee" | "requested_reviewer";
  }>;
  basePriorityScore?: number;
  basePriorityBand?: "high" | "medium" | "low";
  basePriorityReasons?: string[];
  attentionState?: "ready" | "blocked" | "draft" | "stale";
  responsibilitySignals?: {
    people: string[];
    organizations: string[];
    roles: {
      author: string[];
      assignee: string[];
      requestedReviewer: string[];
    };
  };
}
```

#### `TriageIssueRecord`
```ts
{
  type: "issue";
  id: number;
  number: number;
  repo: string;
  title: string;
  url: string;
  author: string;
  assignees: string[];
  state: "open";
  createdAt: string;
  updatedAt: string;
  labels: string[];
  searchText: string;  // Lowercased title + body + labels + people
}
```

#### `TriageSnapshot`
```ts
{
  collectedAt: string;
  repos: string[];
  items: Array<TriagePullRequestRecord | TriageIssueRecord>;
  filterOptions: {
    repos: string[];
    labels: Array<{
      name: string;
      color: string;
      textColor: string;
      description: string | null;
      count: number;
    }>;
    assignees: Array<{
      login: string;
      name: string;
      role: string | null;
      organization: string | null;
      source: "team" | "external";
      count: number;
    }>;
    assigneeGroups: Array<{
      id: string;
      label: string;
      description: string;
      assignees: string[];
      includeUnassigned: boolean;
      count: number;
    }>;
    people?: Array<{
      login: string;
      displayName: string;
      organization: string | null;
      source: "team" | "external";
      rosterRole: string | null;
      involvementRoles: Array<"author" | "assignee" | "requested_reviewer">;
      count: number;  // unique PR count
    }>;
    organizations?: Array<{
      name: string;
      count: number;      // unique PR count
      peopleCount: number;
      source: "team" | "external" | "mixed";
    }>;
  };
  summary: {
    totalItems: number;
    totalPrs: number;
    totalIssues: number;
    draftPrs: number;
    reviewablePrs: number;
    blockedPrs: number;
    passedChecksPrs: number;
  };
}
```

#### `DailyReviewRecord`
```ts
{
  type: "review";
  reviewId: number;
  repo: string;
  prNumber: number;
  prTitle: string;
  prUrl: string;
  prAuthor: string;
  reviewer: string;
  state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED";
  submittedAt: string;
  prIsDraft: boolean;
  prMergedAt: string | null;
}
```

### `src/lib/types.ts` — `ActivityItem`

Key field additions:
- `labels?: string[]` — GitHub label names; `undefined` for records from daily files collected before labels were added. UI renders `—`.

---

## Storage Layout

### Data branch (`data`)

```
public/
  daily/
    YYYY-MM-DD.json    ← one file per UTC calendar day (DailyFile format)
  open-items.json      ← single overwritable file (OpenItemsFile format)
  snapshots/
    triage-open-items.json  ← current repo triage snapshot
    7d.json            ← DashboardData for 7-day window
    30d.json           ← DashboardData for 30-day window
    90d.json           ← DashboardData for 90-day window
    meta.json          ← snapshot metadata (generatedAt, etc.)
```

### `DailyFile` format
```ts
{
  date: string;         // "YYYY-MM-DD"
  collectedAt: string;  // ISO
  repos: string[];
  records: DailyRecord[];  // DailyIssueRecord | DailyPrRecord | DailyReviewRecord
}
```

### `OpenItemsFile` format
```ts
{
  collectedAt: string;
  repos: string[];
  records: Array<DailyIssueRecord | OpenPrRecord>;
}
```

### Triage rollup rules

#### Review decision rollup

Review state is reduced from the latest submitted review per reviewer:

1. Any latest reviewer state `CHANGES_REQUESTED` => `changes_requested`
2. Else any latest reviewer state `APPROVED` => `approved`
3. Else any review present => `commented`
4. Else => `none`

#### Checks rollup

Checks are intentionally collapsed for triage filtering:

1. If check runs exist, they are the source of truth
2. `passed` when every completed run concludes in `success`, `neutral`, or `skipped`
3. `other` for pending, failed, cancelled, timed out, action required, or unknown/non-passing outcomes
4. If no check runs exist, fall back to combined commit status:
   - `success` => `passed`
   - anything else => `other`

#### Assignee filter semantics

Assignee filtering is based on `assignees[]` only.

- `assignees[]` means GitHub Assignees sidebar ownership
- `requestedReviewers[]` remains review-specific metadata and must not be used for assignee filtering
- Multiple selected assignees use OR semantics
- `includeUnassigned=true` includes items whose `assignees[]` array is empty

#### Focus-analysis semantics

The triage UI computes focus panels from the current filtered slice:

- Assignee concentration counts items per assignee; items with multiple assignees increment each assignee once
- Unassigned items are shown as a synthetic `Unassigned` entry
- Label concentration re-counts labels within the filtered slice, preserving snapshot label colors/descriptions

#### Responsibility-priority semantics

PR responsibility priority is intentionally separate from basic filtering:

- Base filtering (`repo`, `status`, `checks`, `review`, `labels`, `assignees`, `keyword`) reduces the visible triage slice
- Scope filtering (`people[]`, `organizations[]`) does **not** remove PRs; it only changes PR priority ranking and highlights org/person load rows
- Final PR priority is `basePriorityScore + scopeMatchScore`
- Scope contribution weights are fixed in code:
  - `requested_reviewer` > `assignee` > `author`
- `prCount` in org/person load panels is deduplicated per PR
- `loadScore` may accumulate multiple role contributions for the same PR if the same person/org is involved in more than one role
- Legacy snapshots may omit `participants`, `basePriority*`, `attentionState`, `responsibilitySignals`, `filterOptions.people`, and `filterOptions.organizations`; the UI must fall back to the legacy triage view in that case

---

## Aggregation (`src/lib/daily-aggregation.ts`)

Called from `aggregate-daily.ts` (CI) and `src/app/api/dashboard/route.ts` (live/dev mode).

**Input**: Array of daily files + open-items file + roster + config.

**Processing**:
1. Deduplicate records across daily files (by id + type).
2. Open-items file records take priority over matching daily records (fresher state).
3. Issues: open issues (no date filter) assigned to roster members; closed issues within the date range.
4. PRs: open/draft PRs (no date filter) authored by roster members; merged/closed PRs within range.
5. Reviews: filtered to `submittedAt` within range.
6. Labels pass through from record to `ActivityItem.labels` unchanged (`undefined` for legacy records).

**Stale threshold**: Issues/PRs with `updatedAt` older than 30 days get `statusLabel: "Stale issue"` / contribute to `staleItems` counter.

---

## Snapshot Generation (`scripts/aggregate-daily.ts`)

Run after collection in CI (`collect-open-items` job). Reads all daily files + open-items.json, writes all three window snapshots.

**CI trigger**: `collect-and-deploy.yml` — `collect-open-items` job calls `npm run aggregate-daily`.

---

## Labels Backward Compatibility

- `labels?: string[]` is optional in all types.
- Historical daily files without a `labels` field deserialize cleanly with `undefined`.
- Aggregation passes `labels: record.labels` (which is `undefined` for old records).
- UI `LabelsCell` renders `—` whenever labels is `undefined` or empty.
- **No re-collection or backfill of historical files is needed.**
