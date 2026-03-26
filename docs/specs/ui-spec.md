# UI Specification

**Maintenance rule**: Any PR that adds, removes, or reorders a column, filter, or default MUST update this document.

---

## Pages

### /issues

**Component**: `src/components/issues-table.tsx`

#### Filter controls

| Filter | Type | Default | Values |
|--------|------|---------|--------|
| State | Column-header dropdown (ColumnFilterTh) | `["Assigned", "Stale issue"]` | Derived from `item.statusLabel` values present in dataset |

#### Issues table

Columns in order:

| # | Header | Source field | Format | Notes |
|---|--------|-------------|--------|-------|
| 1 | Issue | `item.title` + `item.url` | Linked text | Opens GitHub URL in new tab |
| 2 | State | `item.statusLabel` | Text | Filter column (ColumnFilterTh) |
| 3 | Assignee | `item.contributor` | `@login` | Roster member assigned to the issue |
| 4 | Reporter | `item.author` | `@login` (linked to `github.com/<login>`) | Issue author |
| 5 | Labels | `item.labels` | Label chips (`.label-chip`); `—` when empty/undefined | Optional; undefined for records collected before labels were captured |
| 6 | Created | `item.createdAt` | Relative (`formatDistanceToNowStrict`, e.g. "14 days ago") | |
| 7 | Updated | `item.updatedAt` | Relative (`formatDistanceToNowStrict`) | |
| 8 | Repository | `item.repo` | Full `org/name` string | |

Row limit: 40 (slice).
Empty-state colSpan: 8.

---

### /pull-requests

**Component**: `src/components/authored-prs-table.tsx`

#### Filter controls

| Filter | Type | Default | Values |
|--------|------|---------|--------|
| State | Column-header dropdown (ColumnFilterTh) | `["Open PR"]` | `Open PR`, `Draft PR`, `Merged`, `Closed` |

#### Authored PRs table

Columns in order:

| # | Header | Source field | Format | Notes |
|---|--------|-------------|--------|-------|
| 1 | PR | `item.title` + `item.url` | Linked text | |
| 2 | State | `item.statusLabel` | Text | Filter column |
| 3 | Assignees | `item.prStatus.assignees` | Badge chips with verdict icons | `—` when prStatus absent |
| 4 | Reviewers | `item.prStatus` | Badge chips for verdicts + pending count | `—` when prStatus absent |
| 5 | Labels | `item.labels` | Label chips; `—` when empty/undefined | |
| 6 | CI | `item.prStatus.ciStatus` | `✓` / `✗` / `…` / `—` | |
| 7 | Contributor | `item.contributor` | `@login` | PR author (roster member) |
| 8 | Created | `item.createdAt` | Relative (`formatDistanceToNowStrict`) | |
| 9 | Updated | `item.updatedAt` | Relative (`formatDistanceToNowStrict`) | |
| 10 | Repo | `item.repo` | Short name (`org/name`.split("/").at(-1)) | |

Row limit: 40 (slice).
Empty-state colSpan: 10.

Row highlight (`data-pr-highlight`): `blocked` when CI failing or CHANGES_REQUESTED verdict; `draft` for Draft PRs; `stale` when ageDays ≥ 30.

---

### /reviews

**Component**: `src/components/reviewed-prs-table.tsx`

#### Filter controls

| Filter | Type | Default | Values |
|--------|------|---------|--------|
| Outcome | Chip bar (multi-select toggle) | `["commented"]` | `approved`, `changes_requested`, `commented` |

#### Reviewed PRs table

Columns in order:

| # | Header | Source field | Format |
|---|--------|-------------|--------|
| 1 | Reviewed PR | `item.title` + `item.url` | Linked text |
| 2 | Outcome | `item.state` | Formatted outcome string |
| 3 | Author type | `item.reviewedPrKind` | "Self" / "Teammate" / "External" |
| 4 | Updated | `item.updatedAt` | Relative |
| 5 | Repository | `item.repo` | Full `org/name` |
| 6 | Reviewer | `item.contributor` | `@login` |
| 7 | Author | `item.author` | `@login` |
| 8 | Created | `item.createdAt` | Relative |

Empty-state colSpan: 8.

---

### /triage

**Component**: `src/components/triage-dashboard-page.tsx`

#### Filter controls

| Filter | Type | Default | Values |
|--------|------|---------|--------|
| Type | Chip group (single-select) | `"pr"` | `all`, `pr`, `issue` |
| Status | Chip group (single-select) | `"all"` | `all`, `open`, `draft` |
| Checks | Chip group (single-select) | `"all"` | `all`, `passed`, `other` |
| Review | Chip group (single-select) | `"all"` | `all`, `changes_requested`, `approved`, `commented`, `none` |
| Repository | Select | `"all"` | `"all"` + `snapshot.filterOptions.repos` |
| Keyword | Search input | `""` | Matches precomputed `item.searchText` (title + body + labels + people) |
| Assignees | Searchable multi-select dropdown | `[]` + `includeUnassigned=false` | `snapshot.filterOptions.assignees[].login`; OR semantics across selected assignees |
| Include unassigned | Checkbox inside assignee dropdown | `false` | Includes items with no assignees alongside selected assignees |
| Label include | Searchable multi-select dropdown | `[]` | `snapshot.filterOptions.labels[].name`; AND semantics across selections |
| Label exclude | Searchable multi-select dropdown | `[]` | `snapshot.filterOptions.labels[].name`; excludes any matching label |
| Organization scope | Searchable multi-select dropdown | `[]` | `snapshot.filterOptions.organizations[].name`; reprioritizes PR queue only |
| People scope | Searchable multi-select dropdown | `[]` | `snapshot.filterOptions.people[].login`; reprioritizes PR queue only |

Dropdown bulk action: `Select visible` selects all currently matched labels in the dropdown search.
Assignee bulk action: `Select visible` selects all currently matched assignees in the assignee dropdown search.
Quick group bar: uses `snapshot.filterOptions.assigneeGroups[]` to select precomputed assignee slices such as `All assigned`, `Team`, `External`, `Members`, or `Unassigned`.
Assignee option metadata: each assignee row may show organization/company text (for example `NXP Semiconductor`) in addition to source/role.
Scope semantics: selected organizations and people use OR matching across roles, affect PR priority/load analysis only, and do not remove PRs from the filtered slice.

#### Summary cards

Cards in order:

| # | Label | Source |
|---|-------|--------|
| 1 | Open items | `filteredSummary.totalItems` |
| 2 | Ready PRs | `filteredSummary.reviewablePrs` |
| 3 | Blocked PRs | `filteredSummary.blockedPrs` |
| 4 | Open issues | `filteredSummary.totalIssues` |

#### Responsibility analysis panels

Panels in order:

| # | Panel | Source |
|---|-------|--------|
| 1 | Organization load | `buildTriageLoadRows(filteredPrs, "organization")` |
| 2 | People load | `buildTriageLoadRows(filteredPrs, "person")` |
| 3 | Label concentration | `buildTriageFocusInsights(filteredItems, assigneeOptions, labelOptions).labels` |

Organization/People load panels reflect the current base-filtered PR slice, not the full snapshot. Clicking a row toggles the corresponding scope filter and reranks the PR queue.

#### PR responsibility queue

Columns in order:

| # | Header | Source field | Format | Notes |
|---|--------|-------------|--------|-------|
| 1 | Priority | `buildScopedPriority(item, filters)` | band chip + total score + `Base X + scope Y` + scope reasons | Sorted desc by total priority |
| 2 | PR | `item.title`, `item.url`, `item.number`, `item.author` | Linked title + `#number opened by @author` | |
| 3 | Responsibility | `item.participants` | Author / Assignees / Requested grouped rows | Scope-matched participants are highlighted |
| 4 | Why now | `item.basePriorityReasons` | Chips such as `Ready for review`, `Changes requested`, `Checks need attention`, `Draft`, `Stale` | Base attention only |
| 5 | Labels | `item.labels` + `snapshot.filterOptions.labels` | GitHub-color chips | `—` when empty |
| 6 | Updated | `item.updatedAt` | Relative + ISO timestamp | |
| 7 | Repo | `item.repo` | Short name (`org/name`.split("/").at(-1)) | |

Row highlight (`data-triage-highlight`):
- `reviewable` for PRs with `checksState === "passed"`, not draft, and `reviewDecision !== "changes_requested"`
- `blocked` for PRs with `checksState === "other"` or `reviewDecision === "changes_requested"`
- `draft` for draft PRs

Priority queue appears whenever the current view includes PRs (`type=all` or `type=pr`).

Empty-state colSpan: 7.

#### Issue browse panel

When the current view includes issues (`type=all` or `type=issue`), a separate issue panel is rendered. It explicitly states that responsibility priority applies to PRs only.

Columns in order:

| # | Header | Source field | Format |
|---|--------|-------------|--------|
| 1 | Issue | `item.title`, `item.url`, `item.number`, `item.author` | Linked title + `#number opened by @author` |
| 2 | Assignees | `item.assignees` | `@login` list or `No assignees` |
| 3 | Labels | `item.labels` | GitHub-color chips |
| 4 | Updated | `item.updatedAt` | Relative + ISO timestamp |
| 5 | Repo | `item.repo` | Short repo name |

Empty-state colSpan: 5.

#### Legacy fallback

If a loaded snapshot lacks `filterOptions.people` / `filterOptions.organizations` or PR responsibility metadata, the page falls back to the legacy open-triage table and the original assignee/label focus panels.

---

### /maintainers

**Component**: `src/components/maintainers-page.tsx`

#### Filter controls

| Filter | Type | Default |
|--------|------|---------|
| Component name | Text input | `""` |
| Person name | Text input (also updated by chart click) | `""` |
| Type | Select | `"all"` |
| Detected from | Date input | `""` |
| Hide no maintainer/collaborator | Checkbox | `true` (checked) |

#### Component ownership table

Columns in order:

| # | Header | Source field |
|---|--------|-------------|
| 1 | Component | `s.name` |
| 2 | Maintainers | `s.maintainers` (PersonList) |
| 3 | Collaborators | `s.collaborators` (PersonList) |
| 4 | Type | `s.type` (TypeBadge) |
| 5 | Detected | `s.detectedAt` |

Empty-state colSpan: 5.
