import { differenceInHours, differenceInMinutes, differenceInCalendarDays, parseISO } from "date-fns";
import pLimit from "p-limit";

import { calculateActivityScore } from "@/lib/scoring";
import { classifyCheckRuns, classifyCombinedStatus } from "@/lib/triage";
import type {
  ActivityItem,
  ContributorMetrics,
  DashboardData,
  DashboardWarning,
  PrStatusSummary,
  RepoActivity,
  ReviewerVerdict,
  ReviewSourceBreakdown,
  ReviewOutcomeBreakdown,
  RosterMember,
  RangeOption,
} from "@/lib/types";

export type GitHubLabel = {
  name: string;
  color?: string;
  description?: string | null;
};

export type SearchItem = {
  id: number;
  number: number;
  title: string;
  html_url: string;
  repository_url: string;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  state: string;
  draft?: boolean;
  body?: string | null;
  user: { login: string };
  assignees?: Array<{ login: string }>;
  labels?: GitHubLabel[];
  pull_request?: { url: string };
};

type SearchResponse = {
  total_count: number;
  incomplete_results: boolean;
  items: SearchItem[];
};

type SearchCollection = {
  totalCount: number;
  incompleteResults: boolean;
  items: SearchItem[];
  capped: boolean;
};

export type PullRequestDetail = {
  id: number;
  number: number;
  title: string;
  html_url: string;
  draft: boolean;
  created_at: string;
  updated_at: string;
  merged_at: string | null;
  state: string;
  requested_reviewers: Array<{ login: string }>;
  assignees: Array<{ login: string }>;
  labels?: GitHubLabel[];
  body?: string | null;
  user: { login: string };
  head: { sha: string; repo: { full_name: string } | null };
  base: { repo: { full_name: string } | null };
};

export type PullRequestReview = {
  id: number;
  state: string;
  submitted_at: string | null;
  user: { login: string } | null;
};

type RepoAccumulator = {
  issues: number;
  prs: number;
  reviews: number;
  contributors: Set<string>;
};

type RateLimitResponse = {
  resources?: {
    core?: {
      remaining?: number;
    };
  };
};

type ContributorAccumulator = ContributorMetrics;

const API_ROOT = "https://api.github.com";
const ORG = process.env.GITHUB_ORG ?? "zephyrproject-rtos";
const SEARCH_PAGE_LIMIT = Number(process.env.SEARCH_PAGE_LIMIT ?? 10);
const SEARCH_API_MAX_PAGES = 10;
const PR_DETAIL_LIMIT_DEFAULT = 40;
const REVIEW_DETAIL_LIMIT_DEFAULT = 500;
const SEARCH_QUERY_CONCURRENCY = Number(process.env.SEARCH_QUERY_CONCURRENCY ?? 4);
const SEARCH_PARTITION_MIN_WINDOW_MS = Number(process.env.SEARCH_PARTITION_MIN_WINDOW_MS ?? 60000);
const limit = pLimit(4);
const searchQueryLimit = pLimit(SEARCH_QUERY_CONCURRENCY);

const DEFAULT_SEARCH_MIN_INTERVAL_MS = 2200;
let searchThrottleChain: Promise<void> = Promise.resolve();
let lastSearchRequestAt = 0;

function shouldLogGitHubRequests() {
  if (process.env.VITEST || process.env.NODE_ENV === "test") {
    return false;
  }

  const configured = process.env.GITHUB_LOG_REQUESTS;
  if (configured) {
    return configured === "1" || configured.toLowerCase() === "true";
  }

  return process.env.NODE_ENV !== "production";
}

function logGitHubRequest(message: string) {
  if (!shouldLogGitHubRequests()) {
    return;
  }

  console.info(`[github] ${message}`);
}

function getSearchMinIntervalMs() {
  if (process.env.VITEST || process.env.NODE_ENV === "test") {
    return 0;
  }

  const configured = Number(process.env.GITHUB_SEARCH_MIN_INTERVAL_MS ?? "");
  if (Number.isFinite(configured) && configured >= 0) {
    return configured;
  }

  return DEFAULT_SEARCH_MIN_INTERVAL_MS;
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

function throttleGitHubSearch() {
  const minIntervalMs = getSearchMinIntervalMs();
  if (minIntervalMs <= 0) {
    return Promise.resolve();
  }

  searchThrottleChain = searchThrottleChain
    .catch(() => {})
    .then(async () => {
      const now = Date.now();
      const waitMs = Math.max(0, lastSearchRequestAt + minIntervalMs - now);
      if (waitMs > 0) {
        await sleep(waitMs);
      }
      lastSearchRequestAt = Date.now();
    });

  return searchThrottleChain;
}

function emptyMetrics() {
  return {
    openAssignedIssues: 0,
    closedIssues: 0,
    openAuthoredPrs: 0,
    draftPrs: 0,
    mergedPrs: 0,
    closedUnmergedPrs: 0,
    reviewsSubmitted: 0,
    pendingReviewRequests: 0,
    staleItems: 0,
    reviewApproved: 0,
    reviewChangesRequested: 0,
    reviewCommented: 0,
    reviewSelfAuthored: 0,
    reviewTeamAuthored: 0,
    reviewExternalAuthored: 0,
  };
}

function getHeaders(token?: string): HeadersInit {
  const headers: HeadersInit = {
    Accept: "application/vnd.github+json",
    "User-Agent": "zephyr-team-activity-dashboard",
    "X-GitHub-Api-Version": "2022-11-28",
  };

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  return headers;
}

export class GitHubRequestError extends Error {
  constructor(
    public readonly status: number,
    public readonly statusText: string,
    public readonly rateLimitRemaining: number | null = null,
    public readonly requestPath: string | null = null,
    public readonly responseBody: string | null = null,
  ) {
    const pathText = requestPath ? ` (${requestPath})` : "";
    const bodyText = responseBody ? `: ${responseBody}` : "";
    super(`GitHub request failed: ${status} ${statusText}${pathText}${bodyText}`);
  }
}

async function fetchGitHub<T>(path: string, token?: string): Promise<T> {
  const startedAt = Date.now();
  logGitHubRequest(`GET ${path}`);

  const response = await fetch(`${API_ROOT}${path}`, {
    headers: getHeaders(token),
    next: { revalidate: 0 },
  });

  const rateLimitRemainingHeader = response.headers?.get("x-ratelimit-remaining") ?? null;
  const durationMs = Date.now() - startedAt;

  if (!response.ok) {
    const responseBody = await response
      .text()
      .then((text) => (text ? text.replace(/\s+/g, " ").slice(0, 500) : null))
      .catch(() => null);
    logGitHubRequest(
      `ERROR ${response.status} ${response.statusText} ${path} remaining=${rateLimitRemainingHeader ?? "unknown"} duration=${durationMs}ms`,
    );
    throw new GitHubRequestError(
      response.status,
      response.statusText,
      rateLimitRemainingHeader === null ? null : Number(rateLimitRemainingHeader),
      path,
      responseBody,
    );
  }

  logGitHubRequest(`OK ${response.status} ${path} remaining=${rateLimitRemainingHeader ?? "unknown"} duration=${durationMs}ms`);

  return (await response.json()) as T;
}

export async function probeGitHubConnection(token: string) {
  const checkedAt = new Date().toISOString();
  const response = await fetch(`${API_ROOT}/rate_limit`, {
    headers: getHeaders(token),
    next: { revalidate: 0 },
  });

  if (!response.ok) {
    const rateLimitRemainingHeader = response.headers.get("x-ratelimit-remaining");
    throw new GitHubRequestError(
      response.status,
      response.statusText,
      rateLimitRemainingHeader === null ? null : Number(rateLimitRemainingHeader),
    );
  }

  const body = (await response.json()) as RateLimitResponse;

  return {
    checkedAt,
    rateLimitRemaining: body.resources?.core?.remaining ?? null,
  };
}

async function searchIssues(query: string, page: number, token?: string): Promise<SearchResponse> {
  await throttleGitHubSearch();
  return fetchGitHub<SearchResponse>(`/search/issues?q=${encodeURIComponent(query)}&per_page=100&page=${page}`, token);
}

async function searchAcrossPages(query: string, maxPages = SEARCH_PAGE_LIMIT, token?: string) {
  const pagesToFetch = Math.min(maxPages, SEARCH_API_MAX_PAGES);
  logGitHubRequest(`search start pages=${pagesToFetch}`);
  const firstPage = await searchIssues(query, 1, token);
  const allItems: SearchItem[] = [...firstPage.items];
  const totalCount = firstPage.total_count;
  let incompleteResults = firstPage.incomplete_results;

  if (totalCount > pagesToFetch * 100) {
    logGitHubRequest(`search capped total=${totalCount} pages=${pagesToFetch} — fetching all ${pagesToFetch} pages`);
  }

  for (let page = 2; page <= pagesToFetch; page += 1) {
    const response = await searchIssues(query, page, token);
    incompleteResults = incompleteResults || response.incomplete_results;
    allItems.push(...response.items);

    if (response.items.length < 100) {
      break;
    }
  }

  return {
    totalCount,
    incompleteResults,
    items: allItems,
    capped: maxPages > pagesToFetch || totalCount > allItems.length,
  };
}

function searchItemKey(item: SearchItem) {
  return item.pull_request?.url ?? item.html_url;
}

function dedupeSearchItems(items: SearchItem[]) {
  return Array.from(new Map(items.map((item) => [searchItemKey(item), item])).values());
}

function combineSearchCollections(results: SearchCollection[]): SearchCollection {
  return {
    totalCount: results.reduce((total, result) => total + result.totalCount, 0),
    incompleteResults: results.some((result) => result.incompleteResults),
    items: dedupeSearchItems(results.flatMap((result) => result.items)),
    capped: results.some((result) => result.capped),
  };
}

export async function searchAcrossQueries(queries: string[], token?: string, maxPages = SEARCH_PAGE_LIMIT): Promise<SearchCollection> {
  if (queries.length === 0) {
    return {
      totalCount: 0,
      incompleteResults: false,
      items: [],
      capped: false,
    };
  }

  const results = await Promise.all(
    queries.map((query) =>
      searchQueryLimit(() => searchAcrossPages(query, maxPages, token)),
    ),
  );

  return combineSearchCollections(results);
}

// --- REST list endpoints (no 1000-result cap, uses core rate limit 5000/hr) ---

async function listPagedRest<T>(path: string, token?: string): Promise<T[]> {
  const allItems: T[] = [];
  for (let page = 1; ; page++) {
    const sep = path.includes("?") ? "&" : "?";
    const items = await fetchGitHub<T[]>(`${path}${sep}per_page=100&page=${page}`, token);
    allItems.push(...items);
    if (items.length < 100) break;
  }
  return allItems;
}

/**
 * Lists all open issues for a repo via REST (no 1000-result cap).
 * Filters out pull requests (GitHub returns PRs from /issues too).
 */
export async function listOpenIssuesForRepo(repoFullName: string, token?: string): Promise<SearchItem[]> {
  const items = await listPagedRest<SearchItem>(
    `/repos/${repoFullName}/issues?state=open&sort=updated&direction=desc`,
    token,
  );
  return items.filter((item) => !item.pull_request);
}

/**
 * Lists all open pull requests for a repo via REST (no 1000-result cap).
 * Returns full PR detail objects — no separate per-PR fetch needed.
 */
export async function listOpenPullRequestsForRepo(repoFullName: string, token?: string): Promise<PullRequestDetail[]> {
  return listPagedRest<PullRequestDetail>(
    `/repos/${repoFullName}/pulls?state=open&sort=updated&direction=desc`,
    token,
  );
}

function buildSearchDateRangeQuery(baseQuery: string, qualifier: string, from: string, to: string) {
  return `${baseQuery} ${qualifier}:${from}..${to}`;
}

async function searchAcrossDatePartitions(
  baseQuery: string,
  qualifier: "updated" | "closed",
  from: string,
  to: string,
  token?: string,
): Promise<SearchCollection> {
  const query = buildSearchDateRangeQuery(baseQuery, qualifier, from, to);
  const result = await searchAcrossPages(query, SEARCH_PAGE_LIMIT, token);

  const fromMs = Date.parse(from);
  const toMs = Date.parse(to);
  if (!result.capped || !Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs - fromMs <= SEARCH_PARTITION_MIN_WINDOW_MS) {
    return result;
  }

  logGitHubRequest(`split partition qualifier=${qualifier} from=${from} to=${to} total=${result.totalCount}`);

  const midpointMs = Math.floor((fromMs + toMs) / 2);
  const leftTo = new Date(midpointMs).toISOString();
  const rightFrom = new Date(midpointMs + 1).toISOString();

  const [left, right] = await Promise.all([
    searchAcrossDatePartitions(baseQuery, qualifier, from, leftTo, token),
    searchAcrossDatePartitions(baseQuery, qualifier, rightFrom, to, token),
  ]);

  return combineSearchCollections([left, right]);
}

export async function fetchPullRequestDetails(pullRequestUrl: string, token?: string): Promise<PullRequestDetail> {
  const url = new URL(pullRequestUrl);
  return fetchGitHub<PullRequestDetail>(url.pathname, token);
}

export async function fetchPullRequestReviews(owner: string, repo: string, number: number, token?: string): Promise<PullRequestReview[]> {
  return fetchGitHub<PullRequestReview[]>(`/repos/${owner}/${repo}/pulls/${number}/reviews?per_page=100`, token);
}

type CheckRun = { status: string; conclusion: string | null };
type CheckRunsResponse = { check_runs: CheckRun[] };
type CombinedStatusResponse = { state: string };

export type CommitCheckSummary = {
  ciStatus: "success" | "failure" | "pending" | null;
  checksState: "passed" | "other";
};

export async function fetchCommitCheckSummary(
  repoFullName: string,
  sha: string,
  token?: string,
): Promise<CommitCheckSummary> {
  try {
    const data = await fetchGitHub<CheckRunsResponse>(
      `/repos/${repoFullName}/commits/${sha}/check-runs?per_page=100`,
      token,
    );
    const fromRuns = classifyCheckRuns(data.check_runs);
    if (fromRuns) {
      return fromRuns;
    }
  } catch {}

  try {
    const combinedStatus = await fetchGitHub<CombinedStatusResponse>(
      `/repos/${repoFullName}/commits/${sha}/status`,
      token,
    );
    return classifyCombinedStatus(combinedStatus.state);
  } catch {
    return { ciStatus: null, checksState: "other" };
  }
}

export async function fetchCommitCIStatus(
  repoFullName: string,
  sha: string,
  token?: string,
): Promise<"success" | "failure" | "pending" | null> {
  const summary = await fetchCommitCheckSummary(repoFullName, sha, token);
  return summary.ciStatus;
}

export async function fetchCommitChecksState(
  repoFullName: string,
  sha: string,
  token?: string,
): Promise<"passed" | "other"> {
  const summary = await fetchCommitCheckSummary(repoFullName, sha, token);
  return summary.checksState;
}

export function repoFullNameFromSearchItem(item: SearchItem): string {
  return item.repository_url.replace(`${API_ROOT}/repos/`, "");
}

function createContributorMap(roster: RosterMember[]): Map<string, ContributorAccumulator> {
  return new Map(
    roster.map((member) => [
      member.login.toLowerCase(),
      {
        login: member.login,
        name: member.name,
        role: member.role,
        openAssignedIssues: 0,
        closedIssues: 0,
        openAuthoredPrs: 0,
        draftPrs: 0,
        mergedPrs: 0,
        closedUnmergedPrs: 0,
        reviewsSubmitted: 0,
        pendingReviewRequests: 0,
        staleItems: 0,
        uniqueReviewedPrs: 0,
        reviewSelfAuthored: 0,
        reviewTeamAuthored: 0,
        reviewExternalAuthored: 0,
        reviewCommented: 0,
        repositoriesTouched: 0,
        activityScore: 0,
        archPrs: 0,
        rfcPrs: 0,
      },
    ]),
  );
}

function asActivityItem(
  item: SearchItem,
  contributor: string,
  type: ActivityItem["type"],
  statusLabel: string,
  metrics = emptyMetrics(),
): ActivityItem {
  return {
    id: `${type}-${item.id}-${contributor}`,
    type,
    title: item.title,
    url: item.html_url,
    repo: repoFullNameFromSearchItem(item),
    contributor,
    author: item.user.login,
    state: item.state,
    createdAt: item.created_at,
    updatedAt: item.updated_at,
    ageDays: differenceInCalendarDays(new Date(), parseISO(item.created_at)),
    statusLabel,
    metrics,
  };
}

export async function collectLiveDashboard(roster: RosterMember[], range: RangeOption, token: string): Promise<DashboardData> {
  const rosterLogins = new Set(roster.map((member) => member.login.toLowerCase()));
  const contributorMap = createContributorMap(roster);
  const repoMap = new Map<string, RepoAccumulator>();
  const warnings: DashboardWarning[] = [];
  const reviewOutcomes: ReviewOutcomeBreakdown = {
    approved: 0,
    changesRequested: 0,
    commented: 0,
  };
  const reviewSources: ReviewSourceBreakdown = {
    selfAuthored: 0,
    teamAuthored: 0,
    externalAuthored: 0,
  };
  const activityItems: ActivityItem[] = [];
  const firstReviewHours: number[] = [];
  const mergeHours: number[] = [];
  let searchSamples = 0;
  let detailSamples = 0;

  const staleCutoff = parseISO(range.to).getTime() - 7 * 86400000;

  // Read limits at call time so scripts can override via process.env before calling this function.
  const PR_DETAIL_LIMIT = Number(process.env.PR_DETAIL_LIMIT ?? PR_DETAIL_LIMIT_DEFAULT);
  const REVIEW_DETAIL_LIMIT = Number(process.env.REVIEW_DETAIL_LIMIT ?? REVIEW_DETAIL_LIMIT_DEFAULT);

  // Read at call time (not module load time) so scripts can set process.env.GITHUB_REPOS
  // before calling this function without worrying about import order.
  const GITHUB_REPOS = process.env.GITHUB_REPOS
    ? process.env.GITHUB_REPOS.split(",").map((r) => r.trim()).filter(Boolean)
    : [];

  // Build search queries: repo-scoped (no member filter, post-filter in code) when GITHUB_REPOS
  // is set, or org-wide with chunked member filters as fallback.
  let openIssuesResult: SearchCollection;
  let closedIssuesResult: SearchCollection;
  let openPrsResult: SearchCollection;
  let closedPrsResult: SearchCollection;
  let updatedPrsResult: SearchCollection;
  let reviewResult: SearchCollection;

  if (GITHUB_REPOS.length > 0) {
    // Broad repo-scoped queries (one per repo) for issues and PRs — no member names, post-filter by roster.
    // Reduces total search requests vs org-wide chunked-member queries.
    const repoScope = (base: string) => GITHUB_REPOS.map((repo) => `repo:${repo} ${base}`);

    [openIssuesResult, closedIssuesResult, openPrsResult, closedPrsResult, updatedPrsResult] = await Promise.all([
      searchAcrossQueries(repoScope(`is:issue is:open archived:false sort:updated-desc updated:${range.from}..${range.to}`), token),
      searchAcrossQueries(repoScope(`is:issue is:closed archived:false sort:updated-desc closed:${range.from}..${range.to}`), token),
      searchAcrossQueries(repoScope(`is:pr is:open archived:false sort:updated-desc updated:${range.from}..${range.to}`), token),
      searchAcrossQueries(repoScope(`is:pr is:closed archived:false sort:updated-desc closed:${range.from}..${range.to}`), token),
      searchAcrossQueries(repoScope(`is:pr archived:false sort:updated-desc updated:${range.from}..${range.to}`), token),
    ]);
    // Reuse updatedPrsResult for review discovery. The search is already bounded to GITHUB_REPOS
    // (each repo returns at most SEARCH_PAGE_LIMIT×100 items), so reviewer:login chunked queries
    // are not needed — REVIEW_DETAIL_LIMIT_DEFAULT covers the full bounded result set.
    reviewResult = updatedPrsResult;
  } else {
    // Org-wide fallback: chunk the roster so each query stays within GitHub's query-length limits.
    const ROSTER_CHUNK_SIZE = 20;
    const rosterChunks: RosterMember[][] = [];
    for (let i = 0; i < roster.length; i += ROSTER_CHUNK_SIZE) {
      rosterChunks.push(roster.slice(i, i + ROSTER_CHUNK_SIZE));
    }

    const assigneeQueries = (base: string) =>
      rosterChunks.map((chunk) => {
        const or = chunk.map((m) => `assignee:${m.login}`).join(" OR ");
        return `${base} (${or})`;
      });
    const authorQueries = (base: string) =>
      rosterChunks.map((chunk) => {
        const or = chunk.map((m) => `author:${m.login}`).join(" OR ");
        return `${base} (${or})`;
      });
    const reviewerQueries = (base: string) =>
      rosterChunks.map((chunk) => {
        const or = chunk.map((m) => `reviewer:${m.login}`).join(" OR ");
        return `${base} (${or})`;
      });

    [openIssuesResult, closedIssuesResult, openPrsResult, closedPrsResult, updatedPrsResult, reviewResult] = await Promise.all([
      searchAcrossQueries(assigneeQueries(`org:${ORG} is:issue is:open archived:false sort:updated-desc`).map((q) => `${q} updated:${range.from}..${range.to}`), token),
      searchAcrossQueries(assigneeQueries(`org:${ORG} is:issue is:closed archived:false sort:updated-desc`).map((q) => `${q} closed:${range.from}..${range.to}`), token),
      searchAcrossQueries(authorQueries(`org:${ORG} is:pr is:open archived:false sort:updated-desc`).map((q) => `${q} updated:${range.from}..${range.to}`), token),
      searchAcrossQueries(authorQueries(`org:${ORG} is:pr is:closed archived:false sort:updated-desc`).map((q) => `${q} closed:${range.from}..${range.to}`), token),
      searchAcrossQueries(authorQueries(`org:${ORG} is:pr archived:false sort:updated-desc`).map((q) => `${q} updated:${range.from}..${range.to}`), token),
      searchAcrossQueries(reviewerQueries(`org:${ORG} is:pr archived:false sort:updated-desc`).map((q) => `${q} updated:${range.from}..${range.to}`), token),
    ]);
  }

  const searchResults = [
    openIssuesResult,
    closedIssuesResult,
    openPrsResult,
    closedPrsResult,
    updatedPrsResult,
  ];

  searchSamples +=
    searchResults.reduce((total, result) => total + result.items.length, 0);

  if (searchResults.some((result) => result.incompleteResults)) {
    warnings.push({ level: "warn", message: "GitHub Search returned incomplete results for one or more queries. Totals may be partial." });
  }

  if (searchResults.some((result) => result.capped)) {
    warnings.push({
      level: "warn",
      message:
        "Collection hit the GitHub Search cap (max 1000 results per query) or SEARCH_PAGE_LIMIT. Narrow the query scope for fuller coverage.",
    });
  }

  const teamOpenIssues = openIssuesResult.items.filter((item) =>
    (item.assignees ?? []).some((assignee) => rosterLogins.has(assignee.login.toLowerCase())),
  );

  for (const item of teamOpenIssues) {
    const assignee = (item.assignees ?? []).find((candidate) => rosterLogins.has(candidate.login.toLowerCase()));
    if (!assignee) {
      continue;
    }

    const contributor = contributorMap.get(assignee.login.toLowerCase());
    if (!contributor) {
      continue;
    }

    contributor.openAssignedIssues += 1;
    if (Date.parse(item.updated_at) < staleCutoff) {
      contributor.staleItems += 1;
    }

    const repo = repoFullNameFromSearchItem(item);
    const repoEntry = repoMap.get(repo) ?? { issues: 0, prs: 0, reviews: 0, contributors: new Set<string>() };
    repoEntry.issues += 1;
    repoEntry.contributors.add(contributor.login);
    repoMap.set(repo, repoEntry);

    activityItems.push(
      asActivityItem(item, contributor.login, "issue", Date.parse(item.updated_at) < staleCutoff ? "Stale issue" : "Assigned", {
        ...emptyMetrics(),
        openAssignedIssues: 1,
        staleItems: Date.parse(item.updated_at) < staleCutoff ? 1 : 0,
      }),
    );
  }

  const teamClosedIssues = closedIssuesResult.items.filter((item) =>
    (item.assignees ?? []).some((assignee) => rosterLogins.has(assignee.login.toLowerCase())),
  );

  for (const item of teamClosedIssues) {
    const assignee = (item.assignees ?? []).find((candidate) => rosterLogins.has(candidate.login.toLowerCase()));
    if (!assignee) {
      continue;
    }

    const contributor = contributorMap.get(assignee.login.toLowerCase());
    if (!contributor) {
      continue;
    }

    contributor.closedIssues += 1;

    const repo = repoFullNameFromSearchItem(item);
    const repoEntry = repoMap.get(repo) ?? { issues: 0, prs: 0, reviews: 0, contributors: new Set<string>() };
    repoEntry.issues += 1;
    repoEntry.contributors.add(contributor.login);
    repoMap.set(repo, repoEntry);

    activityItems.push(
      asActivityItem(item, contributor.login, "issue", "Closed", {
        ...emptyMetrics(),
        closedIssues: 1,
      }),
    );
  }

  const authoredPrItems = dedupeSearchItems([...openPrsResult.items, ...closedPrsResult.items]);
  const reviewTargetPrItems = dedupeSearchItems([
    ...reviewResult.items,
    ...updatedPrsResult.items,
    ...authoredPrItems,
    ...openPrsResult.items,
  ]);

  const allTeamPrItems = authoredPrItems.filter((item) =>
    rosterLogins.has(item.user.login.toLowerCase()),
  );

  const uniquePrs = dedupeSearchItems(allTeamPrItems).slice(0, PR_DETAIL_LIMIT);
  const reviewDetailTargets = reviewTargetPrItems.slice(0, REVIEW_DETAIL_LIMIT);

  for (const item of uniquePrs) {
    const contributor = contributorMap.get(item.user.login.toLowerCase());
    if (!contributor) {
      continue;
    }

    const repo = repoFullNameFromSearchItem(item);
    const repoEntry = repoMap.get(repo) ?? { issues: 0, prs: 0, reviews: 0, contributors: new Set<string>() };
    repoEntry.prs += 1;
    repoEntry.contributors.add(contributor.login);
    repoMap.set(repo, repoEntry);

    if (item.state === "open") {
      contributor.openAuthoredPrs += 1;
      if (Date.parse(item.updated_at) < staleCutoff) {
        contributor.staleItems += 1;
      }
    }

    activityItems.push(
      asActivityItem(
        item,
        contributor.login,
        "pull_request",
        item.state === "open" ? "Open PR" : "Closed",
        {
          ...emptyMetrics(),
          openAuthoredPrs: item.state === "open" ? 1 : 0,
          staleItems: item.state === "open" && Date.parse(item.updated_at) < staleCutoff ? 1 : 0,
        },
      ),
    );
  }

  // Only fetch details for PRs in the configured repos (reviewTargetPrItems may include authored PRs
  // from the org-wide fallback path; the filter is a no-op for the repo-scoped path since all items
  // already come from GITHUB_REPOS).
  const detailTargets = reviewDetailTargets
    .filter((item) => item.pull_request?.url)
    .filter((item) => GITHUB_REPOS.length === 0 || GITHUB_REPOS.includes(repoFullNameFromSearchItem(item)))
    .slice(0, REVIEW_DETAIL_LIMIT);

  const detailResults = await Promise.all(
    detailTargets.map((item) =>
      limit(async () => {
        const detail = await fetchPullRequestDetails(item.pull_request!.url, token);
        const repoFullName = detail.base.repo?.full_name ?? detail.head.repo?.full_name;
        if (!repoFullName) {
          return null;
        }
        const [owner, repo] = repoFullName.split("/");
        const reviews = await fetchPullRequestReviews(owner, repo, detail.number, token);
        const ciStatus = item.state === "open" ? await fetchCommitCIStatus(repoFullName, detail.head.sha, token) : null;
        return { item, detail, reviews, repoFullName, ciStatus };
      }),
    ),
  );

  for (const result of detailResults) {
    if (!result) {
      continue;
    }

    detailSamples += 1;
    const { item, detail, reviews, repoFullName, ciStatus } = result;
    const authorContributor = contributorMap.get(item.user.login.toLowerCase());

    if (authorContributor && detail.draft) {
      authorContributor.draftPrs += 1;
      const prItem = activityItems.find((activityItem) => activityItem.type === "pull_request" && activityItem.url === item.html_url);
      if (prItem) {
        prItem.metrics.draftPrs += 1;
        prItem.statusLabel = "Draft PR";
      }
    }

    if (authorContributor && detail.state === "closed") {
      const prItem = activityItems.find((activityItem) => activityItem.type === "pull_request" && activityItem.url === item.html_url);
      if (detail.merged_at) {
        authorContributor.mergedPrs += 1;
        if (prItem) {
          prItem.metrics.mergedPrs += 1;
          prItem.statusLabel = "Merged";
        }
      } else {
        authorContributor.closedUnmergedPrs += 1;
        if (prItem) {
          prItem.metrics.closedUnmergedPrs += 1;
          prItem.statusLabel = "Closed";
        }
      }
    }

    // Compute prStatus for open PRs (reviewer verdicts + CI + cooldown)
    if (item.state === "open") {
      const prItem = activityItems.find(
        (activityItem) => activityItem.type === "pull_request" && activityItem.url === item.html_url,
      );
      if (prItem) {
        const latestByReviewer = new Map<string, PullRequestReview>();
        for (const review of reviews) {
          if (!review.user?.login || !review.submitted_at) continue;
          const key = review.user.login.toLowerCase();
          const existing = latestByReviewer.get(key);
          if (!existing || review.submitted_at > existing.submitted_at!) {
            latestByReviewer.set(key, review);
          }
        }

        const requestedSet = new Set(detail.requested_reviewers.map((r) => r.login.toLowerCase()));
        const requestedVerdicts: ReviewerVerdict[] = [];
        const otherVerdicts: ReviewerVerdict[] = [];

        for (const [reviewerKey, review] of latestByReviewer) {
          const state = review.state.toUpperCase() as ReviewerVerdict["state"];
          if (state !== "APPROVED" && state !== "CHANGES_REQUESTED" && state !== "COMMENTED") continue;
          const verdict: ReviewerVerdict = {
            login: review.user!.login,
            state,
            wasRequested: requestedSet.has(reviewerKey),
          };
          if (verdict.wasRequested) requestedVerdicts.push(verdict);
          else otherVerdicts.push(verdict);
        }

        const pendingRequestedLogins = detail.requested_reviewers
          .filter((r) => !latestByReviewer.has(r.login.toLowerCase()))
          .map((r) => r.login);
        const pendingRequestedCount = pendingRequestedLogins.length;

        const cooldownHours = differenceInHours(new Date(), parseISO(detail.updated_at));
        const prStatus: PrStatusSummary = {
          assignees: detail.assignees.map((a) => a.login),
          requestedVerdicts,
          otherVerdicts,
          pendingRequestedLogins,
          pendingRequestedCount,
          ciStatus: ciStatus ?? null,
          cooldownHours,
          cooldownMet: cooldownHours >= 72,
        };
        prItem.prStatus = prStatus;
      }
    }

    // Pending review requests
    const matchingRequests = detail.requested_reviewers.filter((reviewer) => rosterLogins.has(reviewer.login.toLowerCase()));
    for (const reviewer of matchingRequests) {
      const reviewerMetrics = contributorMap.get(reviewer.login.toLowerCase());
      if (reviewerMetrics) {
        reviewerMetrics.pendingReviewRequests += 1;
        activityItems.push({
          id: `review-request-${detail.id}-${reviewer.login}`,
          type: "review_request",
          title: `Review requested from ${reviewerMetrics.name}`,
          url: item.html_url,
          repo: repoFullName,
          contributor: reviewerMetrics.login,
          author: detail.user.login,
          state: "open",
          createdAt: detail.created_at,
          updatedAt: detail.updated_at,
          ageDays: differenceInCalendarDays(new Date(), parseISO(detail.updated_at)),
          statusLabel: "Pending review request",
          metrics: {
            ...emptyMetrics(),
            pendingReviewRequests: 1,
          },
        });
      }
    }

    const repoEntry = repoMap.get(repoFullName) ?? { issues: 0, prs: 0, reviews: 0, contributors: new Set<string>() };
    if (authorContributor) {
      repoEntry.contributors.add(authorContributor.login);
    }

    const rangedTeamReviews = reviews.filter(
      (review) =>
        Boolean(review.user?.login) &&
        Boolean(review.submitted_at) &&
        rosterLogins.has(review.user!.login.toLowerCase()) &&
        review.submitted_at! >= range.from &&
        review.submitted_at! <= range.to,
    );

    if (rangedTeamReviews.length > 0) {
      const firstReview = rangedTeamReviews
        .filter((review) => review.submitted_at)
        .sort((left, right) => (left.submitted_at! < right.submitted_at! ? -1 : 1))[0];

      if (firstReview?.submitted_at) {
        firstReviewHours.push(Math.abs(differenceInHours(parseISO(firstReview.submitted_at), parseISO(detail.created_at))));
      }
    }

    if (authorContributor && detail.merged_at) {
      mergeHours.push(Math.abs(differenceInHours(parseISO(detail.merged_at), parseISO(detail.created_at))));
    }

    for (const review of rangedTeamReviews) {
      const reviewer = review.user?.login ? contributorMap.get(review.user.login.toLowerCase()) : null;
      if (!reviewer || !review.submitted_at) {
        continue;
      }

      const reviewAuthorLogin = detail.user.login;
      const reviewedPrKind =
        reviewAuthorLogin.toLowerCase() === reviewer.login.toLowerCase()
          ? "authored-by-self"
          : rosterLogins.has(reviewAuthorLogin.toLowerCase())
            ? "authored-by-them"
            : "authored-external";

      reviewer.reviewsSubmitted += 1;
      if (reviewedPrKind === "authored-by-self") {
        reviewer.reviewSelfAuthored += 1;
      } else if (reviewedPrKind === "authored-by-them") {
        reviewer.reviewTeamAuthored += 1;
      } else {
        reviewer.reviewExternalAuthored += 1;
      }
      repoEntry.reviews += 1;
      repoEntry.contributors.add(reviewer.login);
      activityItems.push({
        id: `review-${review.id}`,
        type: "review",
        title: `${item.title} review by ${reviewer.name}`,
        url: item.html_url,
        repo: repoFullName,
        contributor: reviewer.login,
        author: reviewAuthorLogin,
        state: review.state.toLowerCase(),
        createdAt: detail.created_at,
        updatedAt: review.submitted_at,
        ageDays: differenceInCalendarDays(new Date(), parseISO(review.submitted_at)),
        statusLabel:
          reviewedPrKind === "authored-by-self"
            ? `${review.state} · Authored by self`
            : reviewedPrKind === "authored-by-them"
              ? `${review.state} · Authored by teammate`
              : `${review.state} · Authored externally`,
        reviewedPrKind,
        metrics: {
          ...emptyMetrics(),
          reviewsSubmitted: 1,
          reviewApproved: review.state.toUpperCase() === "APPROVED" ? 1 : 0,
          reviewChangesRequested: review.state.toUpperCase() === "CHANGES_REQUESTED" ? 1 : 0,
          reviewCommented: review.state.toUpperCase() === "APPROVED" || review.state.toUpperCase() === "CHANGES_REQUESTED" ? 0 : 1,
          reviewSelfAuthored: reviewedPrKind === "authored-by-self" ? 1 : 0,
          reviewTeamAuthored: reviewedPrKind === "authored-by-them" ? 1 : 0,
          reviewExternalAuthored: reviewedPrKind === "authored-external" ? 1 : 0,
        },
      });

      const state = review.state.toUpperCase();
      if (state === "APPROVED") {
        reviewOutcomes.approved += 1;
      } else if (state === "CHANGES_REQUESTED") {
        reviewOutcomes.changesRequested += 1;
      } else {
        reviewOutcomes.commented += 1;
      }

      if (reviewedPrKind === "authored-by-self") {
        reviewSources.selfAuthored += 1;
      } else if (reviewedPrKind === "authored-by-them") {
        reviewSources.teamAuthored += 1;
      } else {
        reviewSources.externalAuthored += 1;
      }
    }

    repoMap.set(repoFullName, repoEntry);
  }

  const contributors = Array.from(contributorMap.values())
    .map((contributor) => {
      const contributorReviewItems = activityItems.filter((item) => item.type === "review" && item.contributor === contributor.login);
      contributor.repositoriesTouched = Array.from(repoMap.values()).filter((repo) => repo.contributors.has(contributor.login)).length;
      contributor.uniqueReviewedPrs = new Set(contributorReviewItems.map((item) => item.url)).size;
      contributor.activityScore = calculateActivityScore({
        openAssignedIssues: contributor.openAssignedIssues,
        closedIssues: contributor.closedIssues,
        openAuthoredPrs: contributor.openAuthoredPrs,
        mergedPrs: contributor.mergedPrs,
        reviewsSubmitted: contributor.reviewsSubmitted,
        pendingReviewRequests: contributor.pendingReviewRequests,
        staleItems: contributor.staleItems,
      });
      return contributor;
    })
    .filter((contributor) => contributor.activityScore > 0)
    .sort((left, right) => right.activityScore - left.activityScore);

  const repoActivity: RepoActivity[] = Array.from(repoMap.entries())
    .map(([name, values]) => ({
      name,
      issues: values.issues,
      prs: values.prs,
      reviews: values.reviews,
      contributors: values.contributors.size,
    }))
    .sort((left, right) => right.prs + right.reviews - (left.prs + left.reviews));

  const median = (values: number[]) => {
    if (values.length === 0) {
      return null;
    }

    const sorted = [...values].sort((left, right) => left - right);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0 ? Number(((sorted[middle - 1] + sorted[middle]) / 2).toFixed(1)) : sorted[middle];
  };

  const generatedAt = new Date().toISOString();
  const freshnessMinutes = Math.max(0, differenceInMinutes(new Date(generatedAt), new Date(generatedAt)));

  return {
    range,
    generatedAt,
    rosterSize: roster.length,
    rosterMembers: roster,
    warnings,
    summary: {
      openAssignedIssues: contributors.reduce((total, contributor) => total + contributor.openAssignedIssues, 0),
      closedIssues: contributors.reduce((total, contributor) => total + contributor.closedIssues, 0),
      openAuthoredPrs: contributors.reduce((total, contributor) => total + contributor.openAuthoredPrs, 0),
      mergedPrs: contributors.reduce((total, contributor) => total + contributor.mergedPrs, 0),
      reviewsSubmitted: contributors.reduce((total, contributor) => total + contributor.reviewsSubmitted, 0),
      pendingReviewRequests: contributors.reduce((total, contributor) => total + contributor.pendingReviewRequests, 0),
      uniqueReviewedPrs: new Set(activityItems.filter((item) => item.type === "review").map((item) => item.url)).size,
      staleItems: contributors.reduce((total, contributor) => total + contributor.staleItems, 0),
      repositoriesTouched: repoActivity.length,
      medianFirstReviewHours: median(firstReviewHours),
      medianMergeHours: median(mergeHours),
    },
    reviewOutcomes,
    reviewSources,
    contributors,
    repoActivity,
    activityItems: activityItems.sort((left, right) => (left.updatedAt > right.updatedAt ? -1 : 1)),
    syncHealth: {
      source: "live",
      generatedAt,
      freshnessMinutes,
      searchSamples,
      detailSamples,
      liveEnabled: true,
    },
    filterOptions: {
      contributors: roster.map((member) => ({ login: member.login, name: member.name })),
      repos: Array.from(new Set(repoActivity.map((repo) => repo.name))).sort(),
    },
    auth: {
      hasToken: true,
      connectionStatus: "valid",
      message: "Connected to GitHub.",
      checkedAt: generatedAt,
    },
  };
}
