import { describe, expect, it } from "vitest";

import {
  buildScopedPriority,
  buildTriageAssigneeGroups,
  buildTriageAssigneeOptions,
  buildTriageFocusInsights,
  buildTriageLabelOptions,
  buildTriageLoadRows,
  buildTriageOrganizationOptions,
  buildTriagePeopleOptions,
  buildTriageSnapshotFromOpenItemsFile,
  classifyCheckRuns,
  classifyCombinedStatus,
  enrichTriagePullRequestRecord,
  filterTriageItems,
  rollupReviewDecision,
  snapshotSupportsResponsibilityPriority,
  sortTriagePullRequestsByPriority,
  summarizeTriageItems,
} from "@/lib/triage";
import { buildDemoTriageSnapshot } from "@/lib/triage-demo-data";
import { buildTriageSearchParams, parseTriageFilters } from "@/lib/triage-filters";
import type { TriagePullRequestRecord, TriageRecord, TriageSnapshot } from "@/lib/triage-types";

const roster = [
  { login: "alice", name: "Alice", role: "MEMBER", organization: "NXP Semiconductor" },
  { login: "bob", name: "Bob", role: "MEMBER", organization: "NXP Semiconductor" },
  { login: "carol", name: "Carol", role: "MEMBER", organization: "Acme Devices" },
  { login: "dave", name: "Dave", role: "MEMBER", organization: "Acme Devices" },
];

function buildPriorityPr(
  overrides: Partial<TriagePullRequestRecord> & Pick<TriagePullRequestRecord, "id" | "number" | "title">,
) {
  return enrichTriagePullRequestRecord({
    type: "pr",
    id: overrides.id,
    number: overrides.number,
    repo: overrides.repo ?? "zephyrproject-rtos/zephyr",
    title: overrides.title,
    url: overrides.url ?? `https://example.com/pr/${overrides.number}`,
    author: overrides.author ?? "mallory",
    assignees: overrides.assignees ?? [],
    requestedReviewers: overrides.requestedReviewers ?? [],
    state: "open",
    isDraft: overrides.isDraft ?? false,
    createdAt: overrides.createdAt ?? "2099-03-20T00:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2099-03-25T10:00:00.000Z",
    labels: overrides.labels ?? [],
    reviewDecision: overrides.reviewDecision ?? "none",
    checksState: overrides.checksState ?? "passed",
    searchText: overrides.searchText ?? `${overrides.title.toLowerCase()} ${(overrides.author ?? "mallory").toLowerCase()}`,
  }, roster);
}

const items: TriageRecord[] = [
  buildPriorityPr({
    id: 11,
    number: 11,
    title: "Bluetooth cleanup",
    author: "alice",
    assignees: ["alice"],
    requestedReviewers: ["bob"],
    labels: ["area: bluetooth", "platform: native_posix"],
    reviewDecision: "approved",
    checksState: "passed",
    searchText: "bluetooth cleanup fix platform native_posix alice bob",
  }),
  buildPriorityPr({
    id: 12,
    number: 12,
    title: "Nordic board updates",
    author: "carol",
    assignees: [],
    requestedReviewers: ["dave"],
    isDraft: true,
    labels: ["platform: nordic"],
    reviewDecision: "none",
    checksState: "other",
    searchText: "nordic board updates platform nordic carol dave",
  }),
  {
    type: "issue",
    id: 21,
    number: 21,
    repo: "zephyrproject-rtos/zephyr",
    title: "Shell regression",
    url: "https://example.com/issues/21",
    author: "eve",
    assignees: ["alice"],
    state: "open",
    createdAt: "2099-03-17T00:00:00.000Z",
    updatedAt: "2099-03-23T09:00:00.000Z",
    labels: ["bug"],
    searchText: "shell regression bug eve alice",
  },
];

describe("triage helpers", () => {
  it("rolls review decisions up from the latest review per reviewer", () => {
    const decision = rollupReviewDecision([
      {
        state: "APPROVED",
        submitted_at: "2026-03-21T10:00:00.000Z",
        user: { login: "alice" },
      },
      {
        state: "COMMENTED",
        submitted_at: "2026-03-22T10:00:00.000Z",
        user: { login: "alice" },
      },
      {
        state: "CHANGES_REQUESTED",
        submitted_at: "2026-03-23T10:00:00.000Z",
        user: { login: "bob" },
      },
    ]);

    expect(decision).toBe("changes_requested");
  });

  it("classifies check runs and combined status into triage-friendly states", () => {
    expect(
      classifyCheckRuns([
        { status: "completed", conclusion: "success" },
        { status: "completed", conclusion: "neutral" },
        { status: "completed", conclusion: "skipped" },
      ]),
    ).toEqual({ ciStatus: "success", checksState: "passed" });

    expect(
      classifyCheckRuns([
        { status: "completed", conclusion: "success" },
        { status: "in_progress", conclusion: null },
      ]),
    ).toEqual({ ciStatus: "pending", checksState: "other" });

    expect(classifyCombinedStatus("success")).toEqual({ ciStatus: "success", checksState: "passed" });
    expect(classifyCombinedStatus("pending")).toEqual({ ciStatus: "pending", checksState: "other" });
  });

  it("filters triage items across type, status, review, checks, labels, and keyword", () => {
    const filtered = filterTriageItems(items, {
      repo: "zephyrproject-rtos/zephyr",
      type: "pr",
      status: "open",
      checks: "passed",
      review: "approved",
      assignees: ["alice"],
      includeUnassigned: false,
      labelInclude: ["area: bluetooth"],
      labelExclude: ["bug"],
      keyword: "cleanup",
      people: [],
      organizations: [],
    });

    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.number).toBe(11);
  });

  it("supports assignee and unassigned filtering together", () => {
    const filtered = filterTriageItems(items, {
      repo: "all",
      type: "all",
      status: "all",
      checks: "all",
      review: "all",
      assignees: ["alice"],
      includeUnassigned: true,
      labelInclude: [],
      labelExclude: [],
      keyword: "",
      people: [],
      organizations: [],
    });

    expect(filtered.map((item) => item.number)).toEqual([12, 11, 21]);
  });

  it("builds label options and summary counts from triage items", () => {
    const labelOptions = buildTriageLabelOptions(
      new Map([
        ["area: bluetooth", { name: "area: bluetooth", color: "1f6feb", textColor: "#f8fafc", description: "Bluetooth work" }],
        ["bug", { name: "bug", color: "d73a4a", textColor: "#f8fafc", description: "Bug fix" }],
      ]),
      items,
    );

    expect(labelOptions.find((label) => label.name === "area: bluetooth")?.count).toBe(1);
    expect(labelOptions.find((label) => label.name === "bug")?.count).toBe(1);

    expect(summarizeTriageItems(items)).toEqual({
      totalItems: 3,
      totalPrs: 2,
      totalIssues: 1,
      draftPrs: 1,
      reviewablePrs: 1,
      blockedPrs: 1,
      passedChecksPrs: 1,
    });
  });

  it("builds assignee options, groups, and focus insights", () => {
    const assigneeOptions = buildTriageAssigneeOptions(roster, items);
    const assigneeGroups = buildTriageAssigneeGroups(items, assigneeOptions);
    const labelOptions = buildTriageLabelOptions(
      new Map([
        ["area: bluetooth", { name: "area: bluetooth", color: "1f6feb", textColor: "#f8fafc", description: "Bluetooth work" }],
        ["bug", { name: "bug", color: "d73a4a", textColor: "#f8fafc", description: "Bug fix" }],
        ["platform: nordic", { name: "platform: nordic", color: "0052cc", textColor: "#f8fafc", description: "Nordic platform" }],
      ]),
      items,
    );
    const focus = buildTriageFocusInsights(items, assigneeOptions, labelOptions);

    expect(assigneeOptions).toEqual([
      expect.objectContaining({ login: "alice", source: "team", count: 2, organization: "NXP Semiconductor" }),
    ]);
    expect(assigneeGroups.some((group) => group.label === "NXP Semiconductor")).toBe(true);
    expect(assigneeGroups.some((group) => group.id === "team_assignees")).toBe(true);
    expect(assigneeGroups.some((group) => group.id === "unassigned" && group.count === 1)).toBe(true);
    expect(focus.assignees[0]).toEqual(expect.objectContaining({ login: "alice", count: 2, organization: "NXP Semiconductor" }));
    expect(focus.labels[0]).toEqual(expect.objectContaining({ name: "area: bluetooth", count: 1 }));
  });

  it("builds responsibility participants, people, and organizations for priority-capable PRs", () => {
    const pr = buildPriorityPr({
      id: 31,
      number: 31,
      title: "Responsibility rich PR",
      author: "bob",
      assignees: ["carol"],
      requestedReviewers: ["alice"],
    });

    expect(pr.participants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ login: "bob", involvementRole: "author", organization: "NXP Semiconductor" }),
        expect.objectContaining({ login: "carol", involvementRole: "assignee", organization: "Acme Devices" }),
        expect.objectContaining({ login: "alice", involvementRole: "requested_reviewer", organization: "NXP Semiconductor" }),
      ]),
    );
    expect(pr.responsibilitySignals).toEqual({
      people: ["alice", "bob", "carol"],
      organizations: ["Acme Devices", "NXP Semiconductor"],
      roles: {
        author: ["bob"],
        assignee: ["carol"],
        requestedReviewer: ["alice"],
      },
    });

    const people = buildTriagePeopleOptions([pr]);
    const organizations = buildTriageOrganizationOptions([pr]);

    expect(people).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ login: "alice", involvementRoles: ["requested_reviewer"], count: 1 }),
        expect.objectContaining({ login: "bob", involvementRoles: ["author"], count: 1 }),
      ]),
    );
    expect(organizations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "NXP Semiconductor", count: 1, peopleCount: 2 }),
        expect.objectContaining({ name: "Acme Devices", count: 1, peopleCount: 1 }),
      ]),
    );
  });

  it("prioritizes requested reviewers over author-only matches for selected organizations", () => {
    const requestedReviewerPr = buildPriorityPr({
      id: 41,
      number: 41,
      title: "Requested reviewer in selected org",
      author: "mallory",
      requestedReviewers: ["alice"],
      checksState: "passed",
      reviewDecision: "none",
    });
    const authorOnlyPr = buildPriorityPr({
      id: 42,
      number: 42,
      title: "Author only in selected org",
      author: "bob",
      requestedReviewers: [],
      checksState: "passed",
      reviewDecision: "none",
    });

    const sorted = sortTriagePullRequestsByPriority(
      [authorOnlyPr, requestedReviewerPr],
      { people: [], organizations: ["NXP Semiconductor"] },
    );

    expect(sorted.map((item) => item.number)).toEqual([41, 42]);
  });

  it("deduplicates prCount while keeping dual-role scope weight and reasons", () => {
    const dualRolePr = buildPriorityPr({
      id: 51,
      number: 51,
      title: "Dual-role selected person",
      author: "mallory",
      assignees: ["alice"],
      requestedReviewers: ["alice"],
      checksState: "passed",
      reviewDecision: "none",
    });

    const priority = buildScopedPriority(dualRolePr, {
      people: ["alice"],
      organizations: [],
    });
    const peopleRows = buildTriageLoadRows([dualRolePr], "person");
    const aliceRow = peopleRows.find((row) => row.login === "alice");

    expect(priority.scopeMatchScore).toBe(64);
    expect(priority.priorityReasons).toContain("Assigned owner @alice");
    expect(priority.priorityReasons).toContain("Requested review from @alice");
    expect(aliceRow).toEqual(
      expect.objectContaining({
        login: "alice",
        prCount: 1,
        loadScore: dualRolePr.basePriorityScore! + 64,
      }),
    );
  });

  it("keeps ready PRs above changes-requested and draft PRs", () => {
    const readyPr = buildPriorityPr({
      id: 61,
      number: 61,
      title: "Ready PR",
      checksState: "passed",
      reviewDecision: "approved",
    });
    const changesRequestedPr = buildPriorityPr({
      id: 62,
      number: 62,
      title: "Changes requested PR",
      checksState: "passed",
      reviewDecision: "changes_requested",
    });
    const draftPr = buildPriorityPr({
      id: 63,
      number: 63,
      title: "Draft PR",
      isDraft: true,
      checksState: "other",
      reviewDecision: "none",
    });
    const checksBlockedPr = buildPriorityPr({
      id: 64,
      number: 64,
      title: "Checks blocked PR",
      checksState: "other",
      reviewDecision: "commented",
    });

    const sorted = sortTriagePullRequestsByPriority(
      [draftPr, changesRequestedPr, readyPr, checksBlockedPr],
      { people: [], organizations: [] },
    );

    expect(sorted.map((item) => item.number)).toEqual([61, 62, 64, 63]);
  });

  it("groups missing external organizations safely", () => {
    const externalPr = buildPriorityPr({
      id: 71,
      number: 71,
      title: "External-only PR",
      author: "outside-author",
      assignees: [],
      requestedReviewers: ["external-reviewer"],
    });

    expect(externalPr.participants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ login: "outside-author", organization: "Unknown external" }),
        expect.objectContaining({ login: "external-reviewer", organization: "Unknown external" }),
      ]),
    );
    expect(buildTriageOrganizationOptions([externalPr])).toEqual([
      expect.objectContaining({ name: "Unknown external", count: 1 }),
    ]);
  });

  it("builds a seeded demo snapshot for local UI testing", () => {
    const snapshot = buildDemoTriageSnapshot();

    expect(snapshot.items.length).toBeGreaterThanOrEqual(40);
    expect(snapshot.filterOptions.repos.length).toBeGreaterThan(1);
    expect(snapshot.filterOptions.labels.length).toBeGreaterThan(8);
    expect(snapshot.filterOptions.assignees.length).toBeGreaterThan(4);
    expect(snapshot.filterOptions.people?.length ?? 0).toBeGreaterThan(6);
    expect(snapshot.filterOptions.organizations?.length ?? 0).toBeGreaterThan(2);
    expect(snapshot.summary.totalItems).toBe(snapshot.items.length);
    expect(snapshotSupportsResponsibilityPriority(snapshot)).toBe(true);
  });

  it("builds a triage snapshot from open-items data and review records", () => {
    const snapshot = buildTriageSnapshotFromOpenItemsFile(
      {
        collectedAt: "2026-03-26T00:00:00.000Z",
        repos: ["zephyrproject-rtos/zephyr"],
        records: [
          {
            type: "pr",
            id: 11,
            number: 11,
            repo: "zephyrproject-rtos/zephyr",
            title: "Bluetooth cleanup",
            url: "https://example.com/pr/11",
            author: "alice",
            state: "open",
            isDraft: false,
            createdAt: "2026-03-20T00:00:00.000Z",
            updatedAt: "2099-03-24T10:00:00.000Z",
            mergedAt: null,
            assignees: ["alice"],
            requestedReviewers: ["bob"],
            ciStatus: "success",
            labels: ["area: bluetooth"],
          },
          {
            type: "issue",
            id: 21,
            number: 21,
            repo: "zephyrproject-rtos/zephyr",
            title: "Shell regression",
            url: "https://example.com/issues/21",
            author: "eve",
            assignees: [],
            state: "open",
            createdAt: "2026-03-17T00:00:00.000Z",
            updatedAt: "2099-03-23T09:00:00.000Z",
            closedAt: null,
            labels: ["bug"],
          },
        ],
      },
      [
        {
          type: "review",
          reviewId: 1,
          repo: "zephyrproject-rtos/zephyr",
          prNumber: 11,
          prTitle: "Bluetooth cleanup",
          prUrl: "https://example.com/pr/11",
          prAuthor: "alice",
          reviewer: "bob",
          state: "APPROVED",
          submittedAt: "2026-03-24T11:00:00.000Z",
          prIsDraft: false,
          prMergedAt: null,
        },
      ],
      roster,
    );

    expect(snapshot.summary.totalItems).toBe(2);
    expect(snapshot.filterOptions.assignees[0]).toEqual(
      expect.objectContaining({ login: "alice", source: "team", organization: "NXP Semiconductor" }),
    );
    expect(snapshot.filterOptions.assigneeGroups.some((group) => group.label === "NXP Semiconductor")).toBe(true);
    expect(snapshot.filterOptions.people).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ login: "alice", organization: "NXP Semiconductor" }),
        expect.objectContaining({ login: "bob", organization: "NXP Semiconductor" }),
      ]),
    );
    expect(snapshot.filterOptions.organizations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "NXP Semiconductor", count: 1 }),
      ]),
    );
    expect(snapshot.items.find((item) => item.type === "pr")).toEqual(
      expect.objectContaining({
        reviewDecision: "approved",
        checksState: "passed",
        basePriorityBand: "high",
      }),
    );
    expect(snapshotSupportsResponsibilityPriority(snapshot)).toBe(true);
  });
});

describe("triage filter params", () => {
  it("parses and rebuilds triage search params", () => {
    const filters = parseTriageFilters({
      repo: "zephyrproject-rtos/zephyr",
      type: "pr",
      status: "draft",
      checks: "other",
      review: "none",
      assignee: ["bob", "alice"],
      unassigned: "1",
      labelInclude: ["platform: nordic", "area: bluetooth"],
      labelExclude: "bug",
      q: "board",
      person: ["alice", "bob"],
      organization: ["NXP Semiconductor"],
    });

    expect(filters).toEqual({
      repo: "zephyrproject-rtos/zephyr",
      type: "pr",
      status: "draft",
      checks: "other",
      review: "none",
      assignees: ["alice", "bob"],
      includeUnassigned: true,
      labelInclude: ["area: bluetooth", "platform: nordic"],
      labelExclude: ["bug"],
      keyword: "board",
      people: ["alice", "bob"],
      organizations: ["NXP Semiconductor"],
    });

    expect(buildTriageSearchParams(filters).toString()).toContain("repo=zephyrproject-rtos%2Fzephyr");
    expect(buildTriageSearchParams(filters).getAll("assignee")).toEqual(["alice", "bob"]);
    expect(buildTriageSearchParams(filters).get("unassigned")).toBe("1");
    expect(buildTriageSearchParams(filters).getAll("labelInclude")).toEqual(["area: bluetooth", "platform: nordic"]);
    expect(buildTriageSearchParams(filters).getAll("person")).toEqual(["alice", "bob"]);
    expect(buildTriageSearchParams(filters).getAll("organization")).toEqual(["NXP Semiconductor"]);
  });

  it("detects legacy snapshots without responsibility metadata", () => {
    const legacySnapshot: TriageSnapshot = {
      collectedAt: "2026-03-26T00:00:00.000Z",
      repos: ["zephyrproject-rtos/zephyr"],
      items,
      filterOptions: {
        repos: ["zephyrproject-rtos/zephyr"],
        labels: [],
        assignees: [],
        assigneeGroups: [],
      },
      summary: summarizeTriageItems(items),
    };

    expect(snapshotSupportsResponsibilityPriority(legacySnapshot)).toBe(false);
  });
});
