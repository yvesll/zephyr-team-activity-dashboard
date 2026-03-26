/**
 * Open items collection script.
 *
 * Collects all currently open issues and open/draft PRs for all configured repos
 * and writes a single overwritable open-items.json to OPEN_ITEMS_OUT_DIR.
 *
 * Unlike collect-daily.ts, this file has no date scope — it captures current state.
 * Re-running it always overwrites the previous snapshot.
 *
 * Uses the REST list endpoints (/repos/{owner}/{repo}/issues and /pulls) instead of
 * the Search API, so there is no 1000-result cap. The REST endpoints use the core
 * rate limit (5000 req/hr) rather than the search limit (30 req/min).
 *
 * Usage:
 *   npm run collect-open-items
 *   OPEN_ITEMS_OUT_DIR=_data/public npm run collect-open-items
 *
 * Reads GITHUB_TOKEN from .env.local or the GITHUB_TOKEN env var.
 */

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import pLimit from "p-limit";

import { getConfiguredGitHubRepos, getGitHubEnvToken } from "@/lib/github-auth";
import {
  fetchCommitCheckSummary,
  fetchPullRequestReviews,
  listOpenIssuesForRepo,
  listOpenPullRequestsForRepo,
} from "@/lib/github";
import type { DailyIssueRecord, OpenItemsFile, OpenPrRecord } from "@/lib/daily-types";
import {
  buildTriageFilterOptions,
  buildTriageSearchText,
  enrichTriagePullRequestRecord,
  registerGitHubLabels,
  rollupReviewDecision,
  withTriageSummary,
} from "@/lib/triage";
import type { TriageRecord } from "@/lib/triage-types";
import { loadRoster } from "@/lib/roster";

const DAILY_DETAIL_LIMIT = Number(process.env.DAILY_DETAIL_LIMIT ?? 300);
const OPEN_ITEMS_PR_STALE_DAYS = Number(process.env.OPEN_ITEMS_PR_STALE_DAYS ?? 90);
const repoLimit = pLimit(4);
const ciLimit = pLimit(4);

async function main() {
  const outDir = process.env.OPEN_ITEMS_OUT_DIR ?? path.join(process.cwd(), "public");
  const githubRepos = getConfiguredGitHubRepos();
  const roster = await loadRoster();

  const token = getGitHubEnvToken();
  if (!token) {
    console.error("[collect-open-items] No GITHUB_TOKEN found. Set it in .env.local or GITHUB_TOKEN env var.");
    process.exitCode = 1;
    return;
  }

  if (githubRepos.length === 0) {
    throw new Error("[collect-open-items] GITHUB_REPOS must be set. No repos configured.");
  }

  console.log(`[collect-open-items] Fetching open issues and PRs across ${githubRepos.length} repo(s) via REST...`);

  // Fetch issues and PRs for all repos concurrently (capped at 4 parallel repo fetches)
  const [issuesByRepo, prsByRepo] = await Promise.all([
    Promise.all(
      githubRepos.map((repo) => repoLimit(() => listOpenIssuesForRepo(repo, token).then((items) => ({ repo, items })))),
    ),
    Promise.all(
      githubRepos.map((repo) => repoLimit(() => listOpenPullRequestsForRepo(repo, token).then((items) => ({ repo, items })))),
    ),
  ]);

  const records: Array<DailyIssueRecord | OpenPrRecord> = [];
  const triageItems: TriageRecord[] = [];
  const labelMetadata = new Map<string, { name: string; color: string; textColor: string; description: string | null }>();

  // --- Open Issues ---
  for (const { repo, items } of issuesByRepo) {
    for (const item of items) {
      const labels = item.labels ?? [];
      const labelNames = labels.map((label) => label.name);
      registerGitHubLabels(labelMetadata, labels);

      const record: DailyIssueRecord = {
        type: "issue",
        id: item.id,
        number: item.number,
        repo,
        title: item.title,
        url: item.html_url,
        author: item.user.login,
        assignees: (item.assignees ?? []).map((a) => a.login),
        state: "open",
        createdAt: item.created_at,
        updatedAt: item.updated_at,
        closedAt: item.closed_at,
        labels: labelNames,
      };
      records.push(record);
      triageItems.push({
        type: "issue",
        id: item.id,
        number: item.number,
        repo,
        title: item.title,
        url: item.html_url,
        author: item.user.login,
        assignees: (item.assignees ?? []).map((assignee) => assignee.login),
        state: "open",
        createdAt: item.created_at,
        updatedAt: item.updated_at,
        labels: labelNames,
        searchText: buildTriageSearchText(
          item.title,
          item.body,
          labelNames.join(" "),
          item.user.login,
          (item.assignees ?? []).map((assignee) => assignee.login).join(" "),
        ),
      });
    }
  }

  const totalIssues = issuesByRepo.reduce((n, { items }) => n + items.length, 0);
  const staleCutoff = new Date(Date.now() - OPEN_ITEMS_PR_STALE_DAYS * 24 * 60 * 60 * 1000);
  const allPrs = prsByRepo
    .flatMap(({ repo, items }) => items.map((detail) => ({ repo, detail })))
    .filter(({ detail }) => new Date(detail.updated_at) >= staleCutoff);

  const stalePrCount = prsByRepo.reduce((n, { items }) => n + items.length, 0) - allPrs.length;
  console.log(
    `[collect-open-items] ${totalIssues} open issues, ${allPrs.length} open PRs` +
    (stalePrCount > 0 ? ` (${stalePrCount} skipped — not updated in ${OPEN_ITEMS_PR_STALE_DAYS} days)` : "") +
    ` — fetching review + checks detail...`,
  );

  // --- Open PRs: REST list already includes full details (draft, reviewers, assignees).
  //     Reviews + checks require extra fetches per PR — limited to DAILY_DETAIL_LIMIT.
  //     PRs beyond the limit are still written to the file with conservative triage defaults.
  const detailTargets = allPrs.slice(0, DAILY_DETAIL_LIMIT);
  const detailSkipped = allPrs.slice(DAILY_DETAIL_LIMIT);

  if (detailSkipped.length > 0) {
    console.log(
      `[collect-open-items] ${detailSkipped.length} PRs beyond DAILY_DETAIL_LIMIT (${DAILY_DETAIL_LIMIT}) — writing with fallback triage detail`,
    );
  }

  const detailResults = await Promise.all(
    detailTargets.map(({ repo, detail }) =>
      ciLimit(async () => {
        const repoFullName = detail.base.repo?.full_name ?? detail.head.repo?.full_name ?? repo;
        const [owner, repoName] = repoFullName.split("/");

        try {
          const [checkSummaryResult, reviewsResult] = await Promise.allSettled([
            fetchCommitCheckSummary(repoFullName, detail.head.sha, token),
            owner && repoName
              ? fetchPullRequestReviews(owner, repoName, detail.number, token)
              : Promise.resolve([]),
          ]);

          if (checkSummaryResult.status === "rejected") {
            console.warn(
              `[collect-open-items] Failed to fetch checks for PR #${detail.number} in ${repoFullName}: ` +
              `${checkSummaryResult.reason instanceof Error ? checkSummaryResult.reason.message : checkSummaryResult.reason}`,
            );
          }

          if (reviewsResult.status === "rejected") {
            console.warn(
              `[collect-open-items] Failed to fetch reviews for PR #${detail.number} in ${repoFullName}: ` +
              `${reviewsResult.reason instanceof Error ? reviewsResult.reason.message : reviewsResult.reason}`,
            );
          }

          return {
            detail,
            repoFullName,
            ciStatus: checkSummaryResult.status === "fulfilled" ? checkSummaryResult.value.ciStatus : null,
            checksState: checkSummaryResult.status === "fulfilled" ? checkSummaryResult.value.checksState : "other" as const,
            reviews: reviewsResult.status === "fulfilled" ? reviewsResult.value : [],
          };
        } catch {
          return {
            detail,
            repoFullName,
            ciStatus: null as "success" | "failure" | "pending" | null,
            checksState: "other" as const,
            reviews: [],
          };
        }
      }),
    ),
  );

  // Append skipped PRs with conservative triage defaults so no PR data is lost.
  const allPrResults = [
    ...detailResults,
    ...detailSkipped.map(({ repo, detail }) => ({
      detail,
      repoFullName: detail.base.repo?.full_name ?? detail.head.repo?.full_name ?? repo,
      ciStatus: null as "success" | "failure" | "pending" | null,
      checksState: "other" as const,
      reviews: [],
    })),
  ];

  for (const { detail, repoFullName, ciStatus, checksState, reviews } of allPrResults) {
    const labels = detail.labels ?? [];
    const labelNames = labels.map((label) => label.name);
    const assignees = detail.assignees.map((assignee) => assignee.login);
    const requestedReviewers = detail.requested_reviewers.map((reviewer) => reviewer.login);
    registerGitHubLabels(labelMetadata, labels);

    const prRecord: OpenPrRecord = {
      type: "pr",
      id: detail.id,
      number: detail.number,
      repo: repoFullName,
      title: detail.title,
      url: detail.html_url,
      author: detail.user.login,
      state: detail.state === "closed" ? "closed" : "open",
      isDraft: detail.draft,
      createdAt: detail.created_at,
      updatedAt: detail.updated_at,
      mergedAt: detail.merged_at,
      assignees,
      requestedReviewers,
      ciStatus,
      labels: labelNames,
    };
    records.push(prRecord);
    triageItems.push(enrichTriagePullRequestRecord({
      type: "pr",
      id: detail.id,
      number: detail.number,
      repo: repoFullName,
      title: detail.title,
      url: detail.html_url,
      author: detail.user.login,
      assignees,
      requestedReviewers,
      state: "open",
      isDraft: detail.draft,
      createdAt: detail.created_at,
      updatedAt: detail.updated_at,
      labels: labelNames,
      reviewDecision: rollupReviewDecision(reviews),
      checksState,
      searchText: buildTriageSearchText(
        detail.title,
        detail.body,
        labelNames.join(" "),
        detail.user.login,
        assignees.join(" "),
        requestedReviewers.join(" "),
      ),
    }, roster));
  }

  const collectedAt = new Date().toISOString();
  const openItemsFile: OpenItemsFile = {
    collectedAt,
    repos: githubRepos,
    records,
  };
  const triageSnapshot = withTriageSummary({
    collectedAt,
    repos: githubRepos,
    items: triageItems,
    filterOptions: buildTriageFilterOptions(triageItems, roster, labelMetadata),
  });

  const outPath = path.join(outDir, "open-items.json");
  const triageOutPath = path.join(outDir, "snapshots", "triage-open-items.json");
  await mkdir(outDir, { recursive: true });
  await mkdir(path.dirname(triageOutPath), { recursive: true });
  await Promise.all([
    writeFile(outPath, JSON.stringify(openItemsFile, null, 2), "utf8"),
    writeFile(triageOutPath, JSON.stringify(triageSnapshot, null, 2), "utf8"),
  ]);

  console.log(
    `[collect-open-items] Wrote ${records.length} records ` +
    `(${totalIssues} issues, ${allPrResults.length} PRs) to ${outPath}`,
  );
  console.log(
    `[collect-open-items] Wrote triage snapshot ` +
    `(${triageSnapshot.summary.totalItems} items, ${triageSnapshot.filterOptions.labels.length} labels) to ${triageOutPath}`,
  );
  console.log("[collect-open-items] Done.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
