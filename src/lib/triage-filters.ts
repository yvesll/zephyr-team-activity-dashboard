import { withBasePath } from "@/lib/base-path";
import { DEFAULT_TRIAGE_FILTERS } from "@/lib/triage";
import type { TriageChecksState, TriageFilters, TriageRecordType, TriageReviewDecision, TriageStatusFilter } from "@/lib/triage-types";

export type TriageSearchParams = Record<string, string | string[] | undefined>;

function firstValue(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

function parseListParam(value: string | string[] | undefined) {
  const values = Array.isArray(value) ? value : value ? [value] : [];

  return Array.from(
    new Set(
      values
        .flatMap((entry) => entry.split(","))
        .map((entry) => entry.trim())
        .filter(Boolean),
    ),
  ).sort((left, right) => left.localeCompare(right));
}

function parseType(value: string | undefined): TriageFilters["type"] {
  if (value === "pr" || value === "issue" || value === "all") {
    return value;
  }

  return DEFAULT_TRIAGE_FILTERS.type;
}

function parseStatus(value: string | undefined): TriageStatusFilter {
  if (value === "open" || value === "draft" || value === "all") {
    return value;
  }

  return DEFAULT_TRIAGE_FILTERS.status;
}

function parseChecks(value: string | undefined): "all" | TriageChecksState {
  if (value === "passed" || value === "other" || value === "all") {
    return value;
  }

  return DEFAULT_TRIAGE_FILTERS.checks;
}

function parseReview(value: string | undefined): "all" | TriageReviewDecision {
  if (value === "changes_requested" || value === "approved" || value === "commented" || value === "none" || value === "all") {
    return value;
  }

  return DEFAULT_TRIAGE_FILTERS.review;
}

export function parseTriageFilters(searchParams?: TriageSearchParams): TriageFilters {
  const params = searchParams ?? {};

  return {
    repo: firstValue(params.repo) ?? DEFAULT_TRIAGE_FILTERS.repo,
    type: parseType(firstValue(params.type)),
    status: parseStatus(firstValue(params.status)),
    checks: parseChecks(firstValue(params.checks)),
    review: parseReview(firstValue(params.review)),
    assignees: parseListParam(params.assignee),
    includeUnassigned: firstValue(params.unassigned) === "1",
    labelInclude: parseListParam(params.labelInclude),
    labelExclude: parseListParam(params.labelExclude),
    keyword: firstValue(params.q)?.trim() ?? DEFAULT_TRIAGE_FILTERS.keyword,
    people: parseListParam(params.person),
    organizations: parseListParam(params.organization),
  };
}

export function buildTriageSearchParams(filters: TriageFilters) {
  const params = new URLSearchParams();

  if (filters.repo !== DEFAULT_TRIAGE_FILTERS.repo) {
    params.set("repo", filters.repo);
  }

  if (filters.type !== DEFAULT_TRIAGE_FILTERS.type) {
    params.set("type", filters.type);
  }

  if (filters.status !== DEFAULT_TRIAGE_FILTERS.status) {
    params.set("status", filters.status);
  }

  if (filters.checks !== DEFAULT_TRIAGE_FILTERS.checks) {
    params.set("checks", filters.checks);
  }

  if (filters.review !== DEFAULT_TRIAGE_FILTERS.review) {
    params.set("review", filters.review);
  }

  for (const assignee of filters.assignees) {
    params.append("assignee", assignee);
  }

  if (filters.includeUnassigned) {
    params.set("unassigned", "1");
  }

  for (const label of filters.labelInclude) {
    params.append("labelInclude", label);
  }

  for (const label of filters.labelExclude) {
    params.append("labelExclude", label);
  }

  if (filters.keyword.trim()) {
    params.set("q", filters.keyword.trim());
  }

  for (const person of filters.people) {
    params.append("person", person);
  }

  for (const organization of filters.organizations) {
    params.append("organization", organization);
  }

  return params;
}

export function buildTriageHref(pathname: string, filters: TriageFilters) {
  const query = buildTriageSearchParams(filters).toString();
  return withBasePath(query ? `${pathname}?${query}` : pathname);
}

export function filtersToSearchParamRecord(filters: TriageFilters): TriageSearchParams {
  const record: TriageSearchParams = {
    repo: filters.repo === DEFAULT_TRIAGE_FILTERS.repo ? undefined : filters.repo,
    type: filters.type === DEFAULT_TRIAGE_FILTERS.type ? undefined : filters.type,
    status: filters.status === DEFAULT_TRIAGE_FILTERS.status ? undefined : filters.status,
    checks: filters.checks === DEFAULT_TRIAGE_FILTERS.checks ? undefined : filters.checks,
    review: filters.review === DEFAULT_TRIAGE_FILTERS.review ? undefined : filters.review,
    assignee: filters.assignees.length > 0 ? [...filters.assignees] : undefined,
    unassigned: filters.includeUnassigned ? "1" : undefined,
    q: filters.keyword.trim() || undefined,
    person: filters.people.length > 0 ? [...filters.people] : undefined,
    organization: filters.organizations.length > 0 ? [...filters.organizations] : undefined,
  };

  if (filters.labelInclude.length > 0) {
    record.labelInclude = [...filters.labelInclude];
  }

  if (filters.labelExclude.length > 0) {
    record.labelExclude = [...filters.labelExclude];
  }

  return record;
}

export function isTriageRecordType(value: string): value is TriageRecordType {
  return value === "pr" || value === "issue";
}
