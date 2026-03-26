---
title: "feat: Integrate repo PR/issue triage dashboard patterns from gh_dashboard"
type: feat
status: proposed
date: 2026-03-24
---

# feat: Integrate repo PR/issue triage dashboard patterns from gh_dashboard

## Overview

This plan adapts the strongest ideas from `/Users/yvesleo/Repos/gh_dashboard` into the static GitHub Pages architecture used by `zephyr-team-activity-dashboard`.

The goal is **not** to port the Flask app as-is. The goal is to extract the parts that are genuinely valuable for a shared team-facing dashboard and re-implement them in a way that matches this repository's current design:

- daily or scheduled collection in GitHub Actions
- static snapshot data committed to the `data` branch
- client-side filtering in a GitHub Pages / Next.js UI

The resulting feature should provide a shared repo-scoped PR / issue triage page where related users can open the page and apply their own filters without needing a local Flask server or per-user runtime cache.

After the initial `/triage` implementation direction was validated, the product goal sharpened further: the page should not stop at "filterable open items". It should help the team answer **who or which organization currently carries the most important PR responsibility load**, and from that identify which PRs deserve attention first.

That refinement changes the center of gravity of the feature:

- PRs become the primary object of priority analysis
- issues remain on the page, but as a secondary browse/filter experience
- org/person scope becomes a first-class dimension
- status/check/review signals are compressed into an explainable priority model instead of being shown as parallel, redundant columns

---

## Why a direct port is wrong

`gh_dashboard` contains useful product ideas, but several parts are tightly coupled to a single-user local app:

### Do not port directly

1. **GitHub Notifications API as the primary data source**
   - Notifications are user-token-specific, org/SSO-sensitive, and differ across machines even for the same person when token visibility differs.
   - This was observed repeatedly during development of `gh_dashboard`.
   - A shared GitHub Pages dashboard should not depend on one person's notification feed.

2. **SQLite local cache and local "Done" semantics**
   - `gh_dashboard` uses local persistence to emulate Inbox / Local Done.
   - That model is reasonable for a personal local tool but wrong for a shared static dashboard.

3. **On-demand server-side AI requests from the page**
   - GitHub Pages is static. Browser-side provider calls would require exposing or user-providing API keys.
   - AI should either be precomputed during collection or omitted for the first phase.

### Do port conceptually

1. **Triage-first filter model**
   - status
   - checks state
   - review decision
   - label include / exclude
   - keyword search
   - repo selection

2. **Checks simplification**
   - Collapse checks into a practical two-state model:
     - `passed`
     - `other`
   - In `gh_dashboard`, this turned out to be more useful than exposing every low-level state.

3. **Review decision rollup**
   - Normalize PR review state to:
     - `changes_requested`
     - `approved`
     - `commented`
     - `none`

4. **Multi-select label filters**
   - `Label include`
   - `Label exclude`
   - Searchable multi-select
   - "Select all matching" behavior for prefixes like `platform`

5. **Compact, dense table presentation**
   - The latest `gh_dashboard` revisions moved toward tighter cards / rows with action-first metadata.
   - That density goal should carry over, but in this repo's existing table language rather than card-by-card Flask UI.

---

## Proposed feature scope

Add a new shared triage page to this dashboard for **repo-scoped open PRs / issues**, with a responsibility-first PR priority model layered on top.

Suggested route:

- `/triage`

Suggested initial data scope:

- configured repos only
- all open PRs
- all open issues
- optionally recently closed / merged items if needed later, but **open items first**

Current scope refinement:

- **PR priority comes first**
- PRs participate in org/person responsibility analysis and priority ranking
- issues stay visible and filterable, but do **not** enter the new priority score in this phase

This page should help answer:

- Which organizations currently carry the heaviest PR responsibility load?
- Which people currently carry the heaviest PR responsibility load?
- Which PRs should be looked at first for a selected organization or person?
- Which PRs are ready, blocked, draft, or stale, and why?
- Which issues / PRs match certain labels or areas?

---

## Data-source decision

### Recommended source

Use repo-scoped GitHub REST / Search data, not Notifications API.

For daily scheduled collection on GitHub Actions:

- Open issues: existing `listOpenIssuesForRepo()` patterns in `scripts/collect-open-items.ts`
- Open PRs: existing `listOpenPullRequestsForRepo()` patterns in `scripts/collect-open-items.ts`
- PR detail:
  - assignees
  - requested reviewers
  - labels
  - draft/open/closed/merged state
  - head SHA
- Review rollup:
  - fetch reviews for each PR
  - reduce to latest decision per reviewer
- Checks state:
  - fetch `check-runs`
  - optionally fetch combined status
  - when check runs exist, prefer them over combined status for the final rollup

### Explicit non-goal

Do **not** attempt to reproduce GitHub Inbox / Done semantics in the shared static dashboard.

That was one of the most fragile areas in `gh_dashboard`, because:

- Inbox visibility depends on token access
- Done history is not fully available in the public REST notifications model
- cross-machine comparisons become misleading

---

## Valuable logic to reuse from gh_dashboard

### 1. Checks rollup rule

Port the simplified checks classification:

- `passed` if all relevant completed checks conclude in `success` / `neutral` / `skipped`
- `other` for pending, failed, cancelled, or anything non-passing

Important lesson from `gh_dashboard`:

- If detailed check runs exist, trust them more than the combined status field.
- Combined status can still say `pending` even when the GitHub PR page shows "All checks have passed".

This behavior should be documented in the data spec.

### 2. Review-decision rollup rule

Port the latest-review-per-reviewer reduction, then collapse to one summary decision for filtering:

- any `CHANGES_REQUESTED` => `changes_requested`
- else any `APPROVED` => `approved`
- else any review present => `commented`
- else => `none`

This is simple, practical, and worked well in the local prototype.

### 3. Label filter model

Port the UX and semantics, but implement it natively in this repo:

- searchable multi-select include
- searchable multi-select exclude
- bulk "select all matching"
- preserve GitHub label colors

This was one of the highest-value interaction improvements in `gh_dashboard`.

### 4. Summary prompt configuration

If AI summaries are included later, port the config-driven steering concept:

- provider-agnostic `summary_focus_prompt`
- sensible default:
  - quickly summarize description
  - summarize discussion
  - highlight latest status

For GitHub Pages, however, summaries should be:

- precomputed in collection/aggregation, or
- postponed to a later phase

### 5. Keyword search semantics

Reuse the search behavior:

- search title
- search description/body

Do not limit search to just title chips or repo names.

---

## Proposed data model additions

Extend the existing open-item pipeline with a new triage-oriented PR / issue view model. The original v1 fields remain useful, but PRs need an additional responsibility graph and priority metadata.

### Suggested new fields for PR records

```ts
type TriagePullRequestRecord = {
  type: "pr";
  id: number;
  number: number;
  repo: string;
  title: string;
  url: string;
  author: string;
  state: "open" | "closed" | "merged";
  isDraft: boolean;
  createdAt: string;
  updatedAt: string;
  labels: string[];
  assignees: string[];
  requestedReviewers: string[];
  reviewDecision: "changes_requested" | "approved" | "commented" | "none";
  checksState: "passed" | "other";
  searchText: string;
  participants?: Array<{
    login: string;
    displayName: string;
    organization: string | null;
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
};
```

Notes:

- `organization` here means the person's company / roster organization, **not** the GitHub repo owner
- unknown external users should be grouped safely (for example `Unknown external`)
- these fields should remain optional in the stored snapshot so older snapshots can still load and fall back to a simpler UI

### Suggested new fields for issue records

```ts
type TriageIssueRecord = {
  type: "issue";
  id: number;
  number: number;
  repo: string;
  title: string;
  url: string;
  author: string;
  assignees: string[];
  state: "open" | "closed";
  createdAt: string;
  updatedAt: string;
  labels: string[];
  searchText: string;
};
```

Issues deliberately do **not** get responsibility-priority scoring in this phase.

### Suggested filter-option additions

```ts
type TriageSnapshot["filterOptions"] = {
  repos: string[];
  labels: TriageLabelOption[];
  assignees: TriageAssigneeOption[];
  assigneeGroups: TriageAssigneeGroup[];
  people?: Array<{
    login: string;
    displayName: string;
    organization: string | null;
    source: "team" | "external";
    rosterRole: string | null;
    involvementRoles: Array<"author" | "assignee" | "requested_reviewer">;
    count: number;
  }>;
  organizations?: Array<{
    name: string;
    count: number;
    peopleCount: number;
    source: "team" | "external" | "mixed";
  }>;
};
```

These scope options should be derived from **author + assignees + requested reviewers**, not assignees alone.

### Suggested priority formula

The page should compute:

```text
totalPriority = basePriorityScore + scopeMatchScore
```

Where:

- `basePriorityScore` reflects the PR's own urgency state
  - `ready for review` scores highest
  - `changes requested` is high but below ready
  - `checksState=other` is blocked but below ready
  - `draft` is clearly lower
  - `stale` adds supplemental urgency but should not dominate by itself
- `scopeMatchScore` reflects the selected org/person scope
  - `requested reviewer` match is worth the most
  - `assignee` match is next
  - `author` match is lowest and mostly contextual

The UI should always expose the reasons behind the score so the result is explainable, not a black-box number.

### Storage recommendation

Add a dedicated snapshot file rather than overloading existing activity views:

```text
public/snapshots/triage-open-items.json
```

Rationale:

- keeps this feature logically separate from historical team-activity windows
- avoids mixing notifications-style triage semantics into contributor activity metrics

---

## Suggested implementation plan

### Phase 1 — Add triage data collection

Files likely involved:

- `scripts/collect-open-items.ts`
- `src/lib/github.ts`
- `src/lib/daily-types.ts`
- `src/lib/types.ts`
- `src/lib/roster.ts`
- `src/lib/organization.ts`

Tasks:

1. Extend PR collection to compute:
   - `reviewDecision`
   - `checksState`
   - `searchText`
   - participant normalization for `author`, `assignees`, and `requestedReviewers`
   - `basePriorityScore`
   - `basePriorityBand`
   - `basePriorityReasons`
   - `attentionState`
   - `responsibilitySignals`
2. Extend issues to include:
   - `searchText`
3. Emit additional filter metadata for:
   - `people`
   - `organizations`
4. Emit a dedicated triage snapshot artifact

### Phase 2 — Add priority engine and scope-aware aggregation

Files likely involved:

- `src/lib/triage.ts`
- `src/lib/triage-types.ts`
- `src/lib/triage-filters.ts`

Tasks:

1. Keep base filters for:
   - repo
   - type (pr / issue / all)
   - status
   - checks
   - review
   - assignees
   - label include
   - label exclude
   - keyword
2. Add scope filters for:
   - `people[]`
   - `organizations[]`
3. Implement:
   - `buildScopedPriority()`
   - priority sorting for PRs
   - organization load aggregation
   - person load aggregation
4. Keep scope filters additive to base filters rather than replacing them

### Phase 3 — Add triage page and responsibility-first layout

Files likely involved:

- `src/app/triage/page.tsx`
- `src/components/triage-dashboard-page.tsx`
- `src/app/globals.css`

Tasks:

1. Restructure the page into two layers:
   - org/person load analysis
   - PR priority queue
2. Keep issues in a separate browse table / panel
3. Replace redundant `status / review / checks` columns in the PR main table with:
   - `Priority`
   - `Responsibility`
   - `Why now`
4. Make organization/person row clicks toggle scope filters and rerank the PR queue
5. Preserve a legacy fallback view when older snapshots do not contain responsibility-priority metadata

### Phase 4 — Optional AI summaries

Only if needed later.

Recommended approach:

- generate summaries in GitHub Actions using provider credentials stored in Actions secrets
- store results in the snapshot JSON
- expose them read-only in GitHub Pages

Do **not** start with browser-side AI calls in a shared Pages deployment.

---

## UI recommendations for this repo

Adapt, do not clone, the `gh_dashboard` UI.

### Keep

- compact filter chips for low-cardinality dimensions
- searchable dropdowns for repo / labels
- label chips with GitHub colors
- dense rows with important metadata on one line

### Avoid

- a separate "Inbox / Local Done / All" model
- personal unread highlighting
- local-done persistence
- Flask-style card expansion model

### Recommended page layout

Top section:

- page title
- last snapshot updated time
- optional "Refresh data" if wired to workflow_dispatch or a live endpoint

Filter section:

- type chips (`All / PR / Issue`)
- status chips
- checks chips
- review chips
- repo combobox
- assignee combobox
- label include combobox
- label exclude combobox
- keyword input
- organization scope combobox
- people scope combobox

Main content:

- organization load panel
- people load panel
- PR responsibility queue
- issue browse panel

PR queue behavior:

- default sort by priority descending, not just updated time
- show a score and an explanation, not just raw state
- highlight which participants matched the selected scope

Issue behavior:

- keep issue rows filterable and readable
- do not force them into the PR priority model in this phase

---

## What should not be lost from gh_dashboard

These are the main ideas worth preserving:

1. **Filter semantics that map to actual triage decisions**
   - not vanity filters, but "can I review this now?"

2. **Checks simplification**
   - `passed / other` is practical

3. **Review decision rollup**
   - `changes_requested` deserves first-class filtering

4. **Label include / exclude**
   - especially useful for platform / subsystem triage

5. **Search across title + description**
   - much more useful than title-only search

6. **Configurable AI focus prompt**
   - if AI is added later, the steering should remain configurable

---

## Risks / caveats

### 1. GitHub API cost

Computing review decision + checks state for every open PR across many repos can be expensive.

Mitigations:

- cache in the daily artifact
- cap concurrency
- reuse existing repo-level open-item collection architecture
- add metrics/warnings when coverage is partial

### 2. Historical vs current state confusion

This feature should be presented as a **current triage board**, not as historical team activity.

Keep it separated in both code and docs.

### 3. Responsibility-model ambiguity

If "organization" is not defined clearly, readers may confuse:

- repo owner / GitHub organization
- employer / roster organization

This plan uses **person organization / company affiliation** as the scope dimension for responsibility analysis.

### 4. Backward compatibility

Older `triage-open-items.json` files may not contain:

- `participants`
- `basePriority*`
- `attentionState`
- `responsibilitySignals`
- `filterOptions.people`
- `filterOptions.organizations`

The UI should degrade gracefully to the simpler triage table rather than fail to render.

### 5. AI scope creep

Adding AI summaries to a static shared site can easily become a security / cost / latency trap.

Prefer:

- no AI in phase 1
- or precomputed summaries only

---

## Recommended first deliverable

The smallest valuable slice is now slightly different from the original v1, because "filterable open items" alone is not enough.

The smallest valuable slice is:

1. Collect open PRs + issues for configured repos daily
2. Compute PR responsibility metadata:
   - `checksState`
   - `reviewDecision`
   - `participants`
   - `basePriorityScore`
   - `basePriorityReasons`
3. Add scope filter options:
   - `organizations`
   - `people`
4. Add a `/triage` page
5. Add filters:
   - repo
   - type
   - status
   - checks
   - review
   - assignee
   - label include
   - label exclude
   - keyword
   - organization scope
   - people scope
6. Add:
   - organization load panel
   - people load panel
   - PR responsibility queue
   - issue browse panel

That will capture the most important value from `gh_dashboard` while also addressing the team's later-stated need: not just filtering PRs, but identifying which organizations and which people should be looked at first.

---

## Suggested follow-up spec updates if implemented

If this plan is accepted and implemented, the following docs must be updated:

- `docs/specs/ui-spec.md`
  - add `/triage`
  - add all new filter controls and defaults
  - add PR priority queue columns and ordering
  - document issue browse behavior
  - document legacy fallback behavior

- `docs/specs/data-spec.md`
  - describe triage snapshot generation
  - document review-decision rollup
  - document checks rollup rule
  - document label include/exclude filter semantics
  - document org/person scope filter semantics
  - document responsibility-priority fields and fallback behavior
