import { differenceInCalendarDays, parseISO } from "date-fns";

import type { DailyReviewRecord, OpenItemsFile } from "@/lib/daily-types";
import { resolveOrganization } from "@/lib/organization";
import type {
  TriageAssigneeGroup,
  TriageAssigneeOption,
  TriageFilters,
  TriageFocusInsights,
  TriageLabelOption,
  TriageLoadRow,
  TriageOrganizationOption,
  TriageParticipant,
  TriageParticipantRole,
  TriagePersonOption,
  TriagePullRequestRecord,
  TriageRecord,
  TriageReviewDecision,
  TriageScopedPriority,
  TriageSnapshot,
  TriageSummary,
} from "@/lib/triage-types";

type ReviewLike = {
  state: string;
  submitted_at: string | null;
  user: { login: string } | null;
};

type GitHubLabelLike = {
  name: string;
  color?: string | null;
  description?: string | null;
};

type RosterMemberLike = {
  login: string;
  name: string;
  role: string;
  organization?: string | null;
};

type TriagePriorityBase = {
  attentionState: NonNullable<TriagePullRequestRecord["attentionState"]>;
  basePriorityBand: NonNullable<TriagePullRequestRecord["basePriorityBand"]>;
  basePriorityReasons: NonNullable<TriagePullRequestRecord["basePriorityReasons"]>;
  basePriorityScore: NonNullable<TriagePullRequestRecord["basePriorityScore"]>;
};

type LoadAccumulator = {
  id: string;
  label: string;
  description: string;
  sourceCounts: { team: number; external: number };
  organization: string | null;
  login: string | null;
  involvementRoles: Set<TriageParticipantRole>;
  prIds: Set<number>;
  loadScore: number;
  readyIds: Set<number>;
  blockedIds: Set<number>;
  draftIds: Set<number>;
};

const PASSING_CHECK_CONCLUSIONS = new Set(["success", "neutral", "skipped"]);
const STALE_PRIORITY_DAYS = 30;
const UNKNOWN_EXTERNAL_ORGANIZATION = "Unknown external";
const UNKNOWN_TEAM_ORGANIZATION = "Unknown team";
const BASE_PRIORITY_THRESHOLDS = {
  high: 70,
  medium: 35,
} as const;
const BASE_ATTENTION_WEIGHTS = {
  ready: 70,
  changesRequested: 48,
  checksBlocked: 34,
  checksAlsoBlocked: 6,
  draft: 8,
  stale: 12,
} as const;
const SCOPE_ROLE_WEIGHTS: Record<TriageParticipantRole, number> = {
  requested_reviewer: 40,
  assignee: 24,
  author: 10,
};

export const DEFAULT_TRIAGE_FILTERS: TriageFilters = {
  repo: "all",
  type: "pr",
  status: "all",
  checks: "all",
  review: "all",
  assignees: [],
  includeUnassigned: false,
  labelInclude: [],
  labelExclude: [],
  keyword: "",
  people: [],
  organizations: [],
};

function uniqueStrings(values: string[]) {
  return Array.from(new Set(values)).sort((left, right) => left.localeCompare(right));
}

function isTriagePullRequestRecord(record: TriageRecord): record is TriagePullRequestRecord {
  return record.type === "pr";
}

function buildRosterLookup(rosterMembers: RosterMemberLike[]) {
  return new Map(rosterMembers.map((member) => [member.login.toLowerCase(), member]));
}

function slugify(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function getParticipantOrganization(
  login: string,
  displayName: string,
  source: "team" | "external",
  explicit?: string | null,
) {
  const resolved = resolveOrganization({
    explicit,
    login,
    name: displayName,
  });

  if (resolved) {
    return resolved;
  }

  return source === "team" ? UNKNOWN_TEAM_ORGANIZATION : UNKNOWN_EXTERNAL_ORGANIZATION;
}

function normalizeParticipant(
  login: string,
  involvementRole: TriageParticipantRole,
  rosterByLogin: Map<string, RosterMemberLike>,
): TriageParticipant {
  const rosterMember = rosterByLogin.get(login.toLowerCase());
  const displayName = rosterMember?.name ?? login;
  const source = rosterMember ? "team" : "external";

  return {
    login: rosterMember?.login ?? login,
    displayName,
    organization: getParticipantOrganization(
      rosterMember?.login ?? login,
      displayName,
      source,
      rosterMember?.organization,
    ),
    source,
    rosterRole: rosterMember?.role ?? null,
    involvementRole,
  };
}

function bandForPriorityScore(score: number) {
  if (score >= BASE_PRIORITY_THRESHOLDS.high) {
    return "high" as const;
  }

  if (score >= BASE_PRIORITY_THRESHOLDS.medium) {
    return "medium" as const;
  }

  return "low" as const;
}

function getPrAgeDays(record: TriagePullRequestRecord) {
  return differenceInCalendarDays(new Date(), parseISO(record.updatedAt));
}

function isStalePr(record: TriagePullRequestRecord) {
  return getPrAgeDays(record) >= STALE_PRIORITY_DAYS;
}

function computeBasePriority(record: TriagePullRequestRecord): TriagePriorityBase {
  const reasons: string[] = [];
  let score = 0;

  if (record.isDraft) {
    score += BASE_ATTENTION_WEIGHTS.draft;
    reasons.push("Draft");
  } else if (isReviewablePr(record)) {
    score += BASE_ATTENTION_WEIGHTS.ready;
    reasons.push("Ready for review");
  } else {
    if (record.reviewDecision === "changes_requested") {
      score += BASE_ATTENTION_WEIGHTS.changesRequested;
      reasons.push("Changes requested");
    }

    if (record.checksState === "other") {
      score += record.reviewDecision === "changes_requested"
        ? BASE_ATTENTION_WEIGHTS.checksAlsoBlocked
        : BASE_ATTENTION_WEIGHTS.checksBlocked;
      reasons.push("Checks need attention");
    }
  }

  if (isStalePr(record)) {
    score += BASE_ATTENTION_WEIGHTS.stale;
    reasons.push("Stale");
  }

  let attentionState: TriagePullRequestRecord["attentionState"] = "ready";
  if (record.isDraft) {
    attentionState = "draft";
  } else if (isBlockedPr(record)) {
    attentionState = "blocked";
  } else if (isStalePr(record)) {
    attentionState = "stale";
  }

  return {
    attentionState,
    basePriorityScore: score,
    basePriorityBand: bandForPriorityScore(score),
    basePriorityReasons: reasons,
  };
}

function buildParticipantsForPullRequest(
  record: Pick<TriagePullRequestRecord, "author" | "assignees" | "requestedReviewers">,
  rosterByLogin: Map<string, RosterMemberLike>,
) {
  const deduped = new Map<string, TriageParticipant>();

  const candidates: Array<[string, TriageParticipantRole]> = [
    [record.author, "author"],
    ...record.assignees.map((login): [string, TriageParticipantRole] => [login, "assignee"]),
    ...record.requestedReviewers.map((login): [string, TriageParticipantRole] => [login, "requested_reviewer"]),
  ];

  for (const [login, involvementRole] of candidates) {
    const key = `${involvementRole}:${login.toLowerCase()}`;
    if (deduped.has(key)) {
      continue;
    }

    deduped.set(key, normalizeParticipant(login, involvementRole, rosterByLogin));
  }

  return [...deduped.values()];
}

function buildResponsibilitySignals(participants: TriageParticipant[]) {
  return {
    people: uniqueStrings(participants.map((participant) => participant.login)),
    organizations: uniqueStrings(
      participants
        .map((participant) => participant.organization)
        .filter((organization): organization is string => Boolean(organization)),
    ),
    roles: {
      author: uniqueStrings(
        participants
          .filter((participant) => participant.involvementRole === "author")
          .map((participant) => participant.login),
      ),
      assignee: uniqueStrings(
        participants
          .filter((participant) => participant.involvementRole === "assignee")
          .map((participant) => participant.login),
      ),
      requestedReviewer: uniqueStrings(
        participants
          .filter((participant) => participant.involvementRole === "requested_reviewer")
          .map((participant) => participant.login),
      ),
    },
  };
}

function getBasePriority(record: TriagePullRequestRecord): TriagePriorityBase {
  if (
    typeof record.basePriorityScore === "number"
    && record.basePriorityBand
    && record.attentionState
    && record.basePriorityReasons
  ) {
    return {
      attentionState: record.attentionState,
      basePriorityBand: record.basePriorityBand,
      basePriorityReasons: [...record.basePriorityReasons],
      basePriorityScore: record.basePriorityScore,
    };
  }

  return computeBasePriority(record);
}

function sortRecordsByUpdated(items: TriageRecord[]) {
  return [...items].sort((left, right) => {
    if (left.updatedAt === right.updatedAt) {
      if (left.repo === right.repo) {
        return right.number - left.number;
      }

      return left.repo.localeCompare(right.repo);
    }

    return right.updatedAt.localeCompare(left.updatedAt);
  });
}

function matchesSelectedScope(
  participant: TriageParticipant,
  selectedPeople: Set<string>,
  selectedOrganizations: Set<string>,
) {
  return selectedPeople.has(participant.login.toLowerCase())
    || (participant.organization ? selectedOrganizations.has(participant.organization.toLowerCase()) : false);
}

function formatScopeReason(
  participant: TriageParticipant,
  selectedPeople: Set<string>,
  selectedOrganizations: Set<string>,
) {
  const matchedPerson = selectedPeople.has(participant.login.toLowerCase());
  const matchedOrganization = participant.organization
    ? selectedOrganizations.has(participant.organization.toLowerCase())
    : false;

  switch (participant.involvementRole) {
    case "requested_reviewer":
      if (matchedPerson) {
        return `Requested review from @${participant.login}`;
      }
      return `Requested review from ${participant.organization}`;
    case "assignee":
      if (matchedPerson) {
        return `Assigned owner @${participant.login}`;
      }
      return `Assigned owner in ${participant.organization}`;
    case "author":
      if (matchedPerson) {
        return `Authored by @${participant.login}`;
      }
      return `Authored in ${participant.organization}`;
  }

  return matchedOrganization ? `Matched ${participant.organization}` : `Matched @${participant.login}`;
}

function summarizeSources(sourceCounts: { team: number; external: number }) {
  if (sourceCounts.team > 0 && sourceCounts.external > 0) {
    return "mixed" as const;
  }

  if (sourceCounts.team > 0) {
    return "team" as const;
  }

  return "external" as const;
}

export function buildTriageSearchText(...parts: Array<string | null | undefined>) {
  return parts
    .flatMap((part) => (part ?? "").split(/\s+/))
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean)
    .join(" ");
}

export function getTriageStatus(record: TriageRecord) {
  if (record.type === "pr" && record.isDraft) {
    return "draft" as const;
  }

  return "open" as const;
}

export function isReviewablePr(record: TriageRecord) {
  return record.type === "pr"
    && !record.isDraft
    && record.reviewDecision !== "changes_requested"
    && record.checksState === "passed";
}

export function isBlockedPr(record: TriageRecord) {
  return record.type === "pr"
    && (record.reviewDecision === "changes_requested" || record.checksState === "other");
}

export function hasResponsibilityPriority(record: TriageRecord): record is TriagePullRequestRecord {
  return record.type === "pr"
    && Array.isArray(record.participants)
    && typeof record.basePriorityScore === "number"
    && Array.isArray(record.basePriorityReasons)
    && Boolean(record.basePriorityBand)
    && Boolean(record.attentionState)
    && Boolean(record.responsibilitySignals);
}

export function snapshotSupportsResponsibilityPriority(snapshot: TriageSnapshot) {
  return (snapshot.filterOptions.people?.length ?? 0) > 0
    && (snapshot.filterOptions.organizations?.length ?? 0) > 0
    && snapshot.items.some(hasResponsibilityPriority);
}

export function summarizeTriageItems(items: TriageRecord[]): TriageSummary {
  return {
    totalItems: items.length,
    totalPrs: items.filter((item) => item.type === "pr").length,
    totalIssues: items.filter((item) => item.type === "issue").length,
    draftPrs: items.filter((item) => item.type === "pr" && item.isDraft).length,
    reviewablePrs: items.filter(isReviewablePr).length,
    blockedPrs: items.filter(isBlockedPr).length,
    passedChecksPrs: items.filter((item) => item.type === "pr" && item.checksState === "passed").length,
  };
}

export function filterTriageItems(items: TriageRecord[], filters: TriageFilters) {
  const includeLabels = new Set(filters.labelInclude.map((label) => label.toLowerCase()));
  const excludeLabels = new Set(filters.labelExclude.map((label) => label.toLowerCase()));
  const assigneeFilter = new Set(filters.assignees.map((assignee) => assignee.toLowerCase()));
  const keyword = filters.keyword.trim().toLowerCase();

  return sortRecordsByUpdated(
    items.filter((item) => {
      if (filters.repo !== "all" && item.repo !== filters.repo) {
        return false;
      }

      if (filters.type !== "all" && item.type !== filters.type) {
        return false;
      }

      const status = getTriageStatus(item);
      if (filters.status !== "all" && status !== filters.status) {
        return false;
      }

      if (filters.checks !== "all") {
        if (item.type !== "pr" || item.checksState !== filters.checks) {
          return false;
        }
      }

      if (filters.review !== "all") {
        if (item.type !== "pr" || item.reviewDecision !== filters.review) {
          return false;
        }
      }

      if (assigneeFilter.size > 0 || filters.includeUnassigned) {
        const itemAssignees = item.assignees.map((assignee) => assignee.toLowerCase());
        const hasSelectedAssignee = itemAssignees.some((assignee) => assigneeFilter.has(assignee));
        const isUnassignedMatch = filters.includeUnassigned && item.assignees.length === 0;

        if (!hasSelectedAssignee && !isUnassignedMatch) {
          return false;
        }
      }

      const itemLabels = new Set(item.labels.map((label) => label.toLowerCase()));

      if (includeLabels.size > 0 && ![...includeLabels].every((label) => itemLabels.has(label))) {
        return false;
      }

      if (excludeLabels.size > 0 && [...excludeLabels].some((label) => itemLabels.has(label))) {
        return false;
      }

      if (keyword && !item.searchText.includes(keyword)) {
        return false;
      }

      return true;
    }),
  );
}

export function rollupReviewDecision(reviews: ReviewLike[]): TriageReviewDecision {
  const latestByReviewer = new Map<string, ReviewLike>();

  for (const review of reviews) {
    if (!review.user?.login || !review.submitted_at) {
      continue;
    }

    const key = review.user.login.toLowerCase();
    const existing = latestByReviewer.get(key);
    if (!existing || review.submitted_at > existing.submitted_at!) {
      latestByReviewer.set(key, review);
    }
  }

  const latestStates = [...latestByReviewer.values()].map((review) => review.state.toUpperCase());

  if (latestStates.includes("CHANGES_REQUESTED")) {
    return "changes_requested";
  }

  if (latestStates.includes("APPROVED")) {
    return "approved";
  }

  if (latestStates.length > 0) {
    return "commented";
  }

  return "none";
}

export function classifyCheckRuns(
  runs: Array<{ status: string; conclusion: string | null }>,
): { ciStatus: "success" | "failure" | "pending" | null; checksState: "passed" | "other" } | null {
  if (runs.length === 0) {
    return null;
  }

  const failureConclusions = new Set(["failure", "cancelled", "timed_out", "action_required"]);
  if (runs.some((run) => run.conclusion !== null && failureConclusions.has(run.conclusion))) {
    return { ciStatus: "failure", checksState: "other" };
  }

  if (runs.some((run) => run.status !== "completed")) {
    return { ciStatus: "pending", checksState: "other" };
  }

  if (runs.every((run) => run.conclusion !== null && PASSING_CHECK_CONCLUSIONS.has(run.conclusion))) {
    return { ciStatus: "success", checksState: "passed" };
  }

  return { ciStatus: null, checksState: "other" };
}

export function classifyCombinedStatus(
  state: string | null | undefined,
): { ciStatus: "success" | "failure" | "pending" | null; checksState: "passed" | "other" } {
  if (state === "success") {
    return { ciStatus: "success", checksState: "passed" };
  }

  if (state === "failure" || state === "error") {
    return { ciStatus: "failure", checksState: "other" };
  }

  if (state === "pending") {
    return { ciStatus: "pending", checksState: "other" };
  }

  return { ciStatus: null, checksState: "other" };
}

export function getGitHubLabelTextColor(color: string) {
  const normalized = color.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(normalized)) {
    return "#f8fafc";
  }

  const red = Number.parseInt(normalized.slice(0, 2), 16);
  const green = Number.parseInt(normalized.slice(2, 4), 16);
  const blue = Number.parseInt(normalized.slice(4, 6), 16);
  const brightness = (red * 299 + green * 587 + blue * 114) / 1000;
  return brightness >= 148 ? "#0f172a" : "#f8fafc";
}

export function buildTriageLabelOptions(
  labelMetadata: Map<string, Omit<TriageLabelOption, "count">>,
  items: TriageRecord[],
) {
  const counts = new Map<string, number>();

  for (const item of items) {
    for (const label of item.labels) {
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
  }

  return [...counts.entries()]
    .map(([name, count]) => {
      const metadata = labelMetadata.get(name) ?? {
        name,
        color: "6b7280",
        textColor: "#f8fafc",
        description: null,
      };

      return {
        ...metadata,
        count,
      };
    })
    .sort((left, right) => left.name.localeCompare(right.name));
}

export function buildTriageAssigneeOptions(
  rosterMembers: RosterMemberLike[],
  items: TriageRecord[],
): TriageAssigneeOption[] {
  const rosterByLogin = buildRosterLookup(rosterMembers);
  const counts = new Map<string, number>();
  const observedLogins = new Map<string, string>();

  for (const item of items) {
    for (const assignee of item.assignees) {
      const key = assignee.toLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (!observedLogins.has(key)) {
        observedLogins.set(key, assignee);
      }
    }
  }

  return [...counts.entries()]
    .map(([key, count]) => {
      const rosterMember = rosterByLogin.get(key);
      const login = rosterMember?.login ?? observedLogins.get(key) ?? key;
      const name = rosterMember?.name ?? login;
      const source = rosterMember ? "team" : "external";

      return {
        login,
        name,
        role: rosterMember?.role ?? null,
        organization: getParticipantOrganization(login, name, source, rosterMember?.organization),
        source,
        count,
      } satisfies TriageAssigneeOption;
    })
    .sort((left, right) => {
      if (right.count !== left.count) {
        return right.count - left.count;
      }

      return left.login.localeCompare(right.login);
    });
}

function countItemsForAssigneeSet(items: TriageRecord[], assignees: Set<string>) {
  return items.filter((item) => item.assignees.some((assignee) => assignees.has(assignee.toLowerCase()))).length;
}

export function buildTriageAssigneeGroups(
  items: TriageRecord[],
  assigneeOptions: TriageAssigneeOption[],
): TriageAssigneeGroup[] {
  const allAssignees = assigneeOptions.map((option) => option.login);
  const teamAssignees = assigneeOptions.filter((option) => option.source === "team").map((option) => option.login);
  const externalAssignees = assigneeOptions.filter((option) => option.source === "external").map((option) => option.login);
  const adminAssignees = assigneeOptions.filter((option) => option.role === "ADMIN").map((option) => option.login);
  const memberAssignees = assigneeOptions.filter((option) => option.role === "MEMBER").map((option) => option.login);
  const unassignedCount = items.filter((item) => item.assignees.length === 0).length;
  const organizationGroups = [...new Set(assigneeOptions.map((option) => option.organization).filter(Boolean))]
    .map((organization) => {
      const orgAssignees = assigneeOptions
        .filter((option) => option.organization === organization)
        .map((option) => option.login);
      return {
        id: `org_${slugify(organization!)}`,
        label: organization!,
        description: `Assignees associated with ${organization}.`,
        assignees: orgAssignees,
        includeUnassigned: false,
        count: countItemsForAssigneeSet(items, new Set(orgAssignees.map((login) => login.toLowerCase()))),
      } satisfies TriageAssigneeGroup;
    })
    .sort((left, right) => {
      if (right.count !== left.count) {
        return right.count - left.count;
      }

      return left.label.localeCompare(right.label);
    });

  const groups: TriageAssigneeGroup[] = [
    {
      id: "all_assigned",
      label: "All assigned",
      description: "Select every assignee currently present in this snapshot.",
      assignees: allAssignees,
      includeUnassigned: false,
      count: countItemsForAssigneeSet(items, new Set(allAssignees.map((login) => login.toLowerCase()))),
    },
    ...organizationGroups,
    {
      id: "team_assignees",
      label: "Team",
      description: "Roster members currently assigned to items.",
      assignees: teamAssignees,
      includeUnassigned: false,
      count: countItemsForAssigneeSet(items, new Set(teamAssignees.map((login) => login.toLowerCase()))),
    },
    {
      id: "external_assignees",
      label: "External",
      description: "Assignees who are not in the roster CSV.",
      assignees: externalAssignees,
      includeUnassigned: false,
      count: countItemsForAssigneeSet(items, new Set(externalAssignees.map((login) => login.toLowerCase()))),
    },
    {
      id: "admins",
      label: "Admins",
      description: "Roster admins currently assigned to items.",
      assignees: adminAssignees,
      includeUnassigned: false,
      count: countItemsForAssigneeSet(items, new Set(adminAssignees.map((login) => login.toLowerCase()))),
    },
    {
      id: "members",
      label: "Members",
      description: "Roster members currently assigned to items.",
      assignees: memberAssignees,
      includeUnassigned: false,
      count: countItemsForAssigneeSet(items, new Set(memberAssignees.map((login) => login.toLowerCase()))),
    },
    {
      id: "unassigned",
      label: "Unassigned",
      description: "Items with no assignee at all.",
      assignees: [],
      includeUnassigned: true,
      count: unassignedCount,
    },
  ];

  return groups.filter((group) => group.count > 0);
}

export function enrichTriagePullRequestRecord(
  record: TriagePullRequestRecord,
  rosterMembers: RosterMemberLike[],
): TriagePullRequestRecord {
  const rosterByLogin = buildRosterLookup(rosterMembers);
  const participants = buildParticipantsForPullRequest(record, rosterByLogin);
  const responsibilitySignals = buildResponsibilitySignals(participants);
  const basePriority = getBasePriority(record);

  return {
    ...record,
    participants,
    responsibilitySignals,
    attentionState: basePriority.attentionState,
    basePriorityBand: basePriority.basePriorityBand,
    basePriorityReasons: basePriority.basePriorityReasons,
    basePriorityScore: basePriority.basePriorityScore,
  };
}

export function buildScopedPriority(
  record: TriagePullRequestRecord,
  filters: Pick<TriageFilters, "people" | "organizations">,
): TriageScopedPriority {
  const basePriority = getBasePriority(record);
  const selectedPeople = new Set(filters.people.map((person) => person.toLowerCase()));
  const selectedOrganizations = new Set(filters.organizations.map((organization) => organization.toLowerCase()));
  const scopeReasons: string[] = [];
  const matchedParticipants: TriageParticipant[] = [];
  let scopeMatchScore = 0;

  for (const participant of record.participants ?? []) {
    if (!matchesSelectedScope(participant, selectedPeople, selectedOrganizations)) {
      continue;
    }

    matchedParticipants.push(participant);
    scopeMatchScore += SCOPE_ROLE_WEIGHTS[participant.involvementRole];
    scopeReasons.push(formatScopeReason(participant, selectedPeople, selectedOrganizations));
  }

  const priorityReasons = uniqueStrings([
    ...(basePriority.basePriorityReasons ?? []),
    ...scopeReasons,
  ]);
  const totalPriorityScore = basePriority.basePriorityScore + scopeMatchScore;

  return {
    totalPriorityScore,
    basePriorityScore: basePriority.basePriorityScore,
    scopeMatchScore,
    priorityBand: bandForPriorityScore(totalPriorityScore),
    priorityReasons,
    matchedParticipants,
  };
}

export function sortTriagePullRequestsByPriority(
  items: TriagePullRequestRecord[],
  filters: Pick<TriageFilters, "people" | "organizations">,
) {
  return [...items].sort((left, right) => {
    const leftPriority = buildScopedPriority(left, filters);
    const rightPriority = buildScopedPriority(right, filters);

    if (rightPriority.totalPriorityScore !== leftPriority.totalPriorityScore) {
      return rightPriority.totalPriorityScore - leftPriority.totalPriorityScore;
    }

    if (rightPriority.scopeMatchScore !== leftPriority.scopeMatchScore) {
      return rightPriority.scopeMatchScore - leftPriority.scopeMatchScore;
    }

    if (right.updatedAt !== left.updatedAt) {
      return right.updatedAt.localeCompare(left.updatedAt);
    }

    return right.number - left.number;
  });
}

export function buildTriagePeopleOptions(items: TriagePullRequestRecord[]): TriagePersonOption[] {
  const people = new Map<string, {
    login: string;
    displayName: string;
    organization: string | null;
    source: "team" | "external";
    rosterRole: string | null;
    involvementRoles: Set<TriageParticipantRole>;
    prIds: Set<number>;
  }>();

  for (const item of items) {
    for (const participant of item.participants ?? []) {
      const key = participant.login.toLowerCase();
      const current = people.get(key) ?? {
        login: participant.login,
        displayName: participant.displayName,
        organization: participant.organization,
        source: participant.source,
        rosterRole: participant.rosterRole,
        involvementRoles: new Set<TriageParticipantRole>(),
        prIds: new Set<number>(),
      };

      current.involvementRoles.add(participant.involvementRole);
      current.prIds.add(item.number);
      people.set(key, current);
    }
  }

  return [...people.values()]
    .map((person) => ({
      login: person.login,
      displayName: person.displayName,
      organization: person.organization,
      source: person.source,
      rosterRole: person.rosterRole,
      involvementRoles: [...person.involvementRoles].sort(),
      count: person.prIds.size,
    }))
    .sort((left, right) => {
      if (right.count !== left.count) {
        return right.count - left.count;
      }

      return left.login.localeCompare(right.login);
    });
}

export function buildTriageOrganizationOptions(items: TriagePullRequestRecord[]): TriageOrganizationOption[] {
  const organizations = new Map<string, {
    name: string;
    prIds: Set<number>;
    logins: Set<string>;
    sourceCounts: { team: number; external: number };
  }>();

  for (const item of items) {
    const groupedByLogin = new Map<string, TriageParticipant>();
    for (const participant of item.participants ?? []) {
      const existing = groupedByLogin.get(participant.login.toLowerCase());
      if (!existing) {
        groupedByLogin.set(participant.login.toLowerCase(), participant);
      }
    }

    for (const participant of groupedByLogin.values()) {
      if (!participant.organization) {
        continue;
      }

      const current = organizations.get(participant.organization) ?? {
        name: participant.organization,
        prIds: new Set<number>(),
        logins: new Set<string>(),
        sourceCounts: { team: 0, external: 0 },
      };

      current.prIds.add(item.number);
      current.logins.add(participant.login.toLowerCase());
      current.sourceCounts[participant.source] += 1;
      organizations.set(participant.organization, current);
    }
  }

  return [...organizations.values()]
    .map((organization) => ({
      name: organization.name,
      count: organization.prIds.size,
      peopleCount: organization.logins.size,
      source: summarizeSources(organization.sourceCounts),
    }))
    .sort((left, right) => {
      if (right.count !== left.count) {
        return right.count - left.count;
      }

      return left.name.localeCompare(right.name);
    });
}

export function buildTriageLoadRows(
  items: TriagePullRequestRecord[],
  dimension: "organization" | "person",
): TriageLoadRow[] {
  const accumulators = new Map<string, LoadAccumulator>();

  for (const item of items) {
    const basePriority = getBasePriority(item);
    const groupedByEntity = new Map<string, {
      id: string;
      label: string;
      description: string;
      sourceCounts: { team: number; external: number };
      organization: string | null;
      login: string | null;
      involvementRoles: Set<TriageParticipantRole>;
      roleScore: number;
    }>();

    for (const participant of item.participants ?? []) {
      const entityId = dimension === "organization"
        ? `organization:${participant.organization ?? UNKNOWN_EXTERNAL_ORGANIZATION}`
        : `person:${participant.login.toLowerCase()}`;
      const label = dimension === "organization"
        ? participant.organization ?? UNKNOWN_EXTERNAL_ORGANIZATION
        : participant.displayName !== participant.login
          ? `${participant.displayName} (@${participant.login})`
          : `@${participant.login}`;
      const description = dimension === "organization"
        ? `${participant.source === "team" ? "Team" : "External"} contributors tied to this organization.`
        : [participant.organization, participant.source === "team" ? "Team" : "External", participant.rosterRole]
          .filter(Boolean)
          .join(" · ");
      const current = groupedByEntity.get(entityId) ?? {
        id: entityId,
        label,
        description,
        sourceCounts: { team: 0, external: 0 },
        organization: participant.organization,
        login: dimension === "person" ? participant.login : null,
        involvementRoles: new Set<TriageParticipantRole>(),
        roleScore: 0,
      };

      current.sourceCounts[participant.source] += 1;
      current.involvementRoles.add(participant.involvementRole);
      current.roleScore += SCOPE_ROLE_WEIGHTS[participant.involvementRole];
      groupedByEntity.set(entityId, current);
    }

    for (const entry of groupedByEntity.values()) {
      const accumulator = accumulators.get(entry.id) ?? {
        id: entry.id,
        label: entry.label,
        description: entry.description,
        sourceCounts: { team: 0, external: 0 },
        organization: entry.organization,
        login: entry.login,
        involvementRoles: new Set<TriageParticipantRole>(),
        prIds: new Set<number>(),
        loadScore: 0,
        readyIds: new Set<number>(),
        blockedIds: new Set<number>(),
        draftIds: new Set<number>(),
      };

      accumulator.sourceCounts.team += entry.sourceCounts.team;
      accumulator.sourceCounts.external += entry.sourceCounts.external;
      accumulator.prIds.add(item.number);
      accumulator.loadScore += basePriority.basePriorityScore + entry.roleScore;
      if (isReviewablePr(item)) {
        accumulator.readyIds.add(item.number);
      }
      if (isBlockedPr(item)) {
        accumulator.blockedIds.add(item.number);
      }
      if (item.isDraft) {
        accumulator.draftIds.add(item.number);
      }
      for (const role of entry.involvementRoles) {
        accumulator.involvementRoles.add(role);
      }
      accumulators.set(entry.id, accumulator);
    }
  }

  return [...accumulators.values()]
    .map((entry) => ({
      id: entry.id,
      label: entry.label,
      description: entry.description,
      prCount: entry.prIds.size,
      loadScore: entry.loadScore,
      readyCount: entry.readyIds.size,
      blockedCount: entry.blockedIds.size,
      draftCount: entry.draftIds.size,
      source: summarizeSources(entry.sourceCounts),
      organization: entry.organization,
      login: entry.login,
      involvementRoles: [...entry.involvementRoles].sort(),
    }))
    .sort((left, right) => {
      if (right.loadScore !== left.loadScore) {
        return right.loadScore - left.loadScore;
      }

      if (right.prCount !== left.prCount) {
        return right.prCount - left.prCount;
      }

      return left.label.localeCompare(right.label);
    });
}

export function registerGitHubLabels(
  labelMetadata: Map<string, Omit<TriageLabelOption, "count">>,
  labels: GitHubLabelLike[],
) {
  for (const label of labels) {
    const color = label.color?.trim() || "6b7280";
    labelMetadata.set(label.name, {
      name: label.name,
      color,
      textColor: getGitHubLabelTextColor(color),
      description: label.description ?? null,
    });
  }
}

export function buildTriageFocusInsights(
  items: TriageRecord[],
  assigneeOptions: TriageAssigneeOption[],
  labelOptions: TriageLabelOption[],
  limit = 8,
): TriageFocusInsights {
  const assigneeMetadata = new Map(
    assigneeOptions.map((option) => [option.login.toLowerCase(), option]),
  );
  const assigneeCounts = new Map<string, number>();
  let unassignedCount = 0;

  for (const item of items) {
    if (item.assignees.length === 0) {
      unassignedCount += 1;
      continue;
    }

    for (const assignee of item.assignees) {
      const key = assignee.toLowerCase();
      assigneeCounts.set(key, (assigneeCounts.get(key) ?? 0) + 1);
    }
  }

  const focusAssignees: TriageFocusInsights["assignees"] = [...assigneeCounts.entries()]
    .map(([loginKey, count]) => {
      const metadata = assigneeMetadata.get(loginKey);
      return {
        login: metadata?.login ?? loginKey,
        name: metadata?.name ?? loginKey,
        role: metadata?.role ?? null,
        organization: metadata?.organization ?? null,
        source: metadata?.source ?? "external",
        count,
      };
    })
    .sort((left, right) => {
      if (right.count !== left.count) {
        return right.count - left.count;
      }

      return left.name.localeCompare(right.name);
    });

  if (unassignedCount > 0) {
    focusAssignees.push({
      login: null,
      name: "Unassigned",
      role: null,
      organization: null,
      source: "none",
      count: unassignedCount,
    });
    focusAssignees.sort((left, right) => {
      if (right.count !== left.count) {
        return right.count - left.count;
      }

      return left.name.localeCompare(right.name);
    });
  }

  const labelMetadata = new Map(
    labelOptions.map((option) => [option.name, option]),
  );
  const focusLabels = buildTriageLabelOptions(labelMetadata, items)
    .sort((left, right) => {
      if (right.count !== left.count) {
        return right.count - left.count;
      }

      return left.name.localeCompare(right.name);
    })
    .slice(0, limit);

  return {
    assignees: focusAssignees.slice(0, limit),
    labels: focusLabels,
  };
}

export function buildTriageFilterOptions(
  items: TriageRecord[],
  rosterMembers: RosterMemberLike[],
  labelMetadata: Map<string, Omit<TriageLabelOption, "count">> = new Map(),
) {
  const assignees = buildTriageAssigneeOptions(rosterMembers, items);
  const prItems = items.filter(hasResponsibilityPriority);

  return {
    repos: [...new Set(items.map((item) => item.repo))].sort(),
    labels: buildTriageLabelOptions(labelMetadata, items),
    assignees,
    assigneeGroups: buildTriageAssigneeGroups(items, assignees),
    people: buildTriagePeopleOptions(prItems),
    organizations: buildTriageOrganizationOptions(prItems),
  };
}

export function buildTriageSnapshotFromOpenItemsFile(
  openItemsFile: OpenItemsFile,
  reviewRecords: DailyReviewRecord[],
  rosterMembers: RosterMemberLike[],
): TriageSnapshot {
  const reviewsByPrUrl = new Map<string, DailyReviewRecord[]>();
  for (const review of reviewRecords) {
    const current = reviewsByPrUrl.get(review.prUrl) ?? [];
    current.push(review);
    reviewsByPrUrl.set(review.prUrl, current);
  }

  const items: TriageRecord[] = openItemsFile.records.map((record) => {
    if (record.type === "issue") {
      return {
        type: "issue",
        id: record.id,
        number: record.number,
        repo: record.repo,
        title: record.title,
        url: record.url,
        author: record.author,
        assignees: [...record.assignees],
        state: "open",
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        labels: [...(record.labels ?? [])],
        searchText: buildTriageSearchText(
          record.title,
          record.author,
          record.assignees.join(" "),
          (record.labels ?? []).join(" "),
        ),
      } satisfies TriageRecord;
    }

    const reviewDecision = rollupReviewDecision(
      (reviewsByPrUrl.get(record.url) ?? []).map((review) => ({
        state: review.state,
        submitted_at: review.submittedAt,
        user: { login: review.reviewer },
      })),
    );

    return enrichTriagePullRequestRecord({
      type: "pr",
      id: record.id,
      number: record.number,
      repo: record.repo,
      title: record.title,
      url: record.url,
      author: record.author,
      assignees: [...(record.assignees ?? [])],
      requestedReviewers: [...record.requestedReviewers],
      state: "open",
      isDraft: record.isDraft,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      labels: [...(record.labels ?? [])],
      reviewDecision,
      checksState: classifyCombinedStatus(record.ciStatus).checksState,
      searchText: buildTriageSearchText(
        record.title,
        record.author,
        (record.assignees ?? []).join(" "),
        record.requestedReviewers.join(" "),
        (record.labels ?? []).join(" "),
      ),
    }, rosterMembers) satisfies TriageRecord;
  });

  return withTriageSummary({
    collectedAt: openItemsFile.collectedAt,
    repos: [...openItemsFile.repos],
    items,
    filterOptions: buildTriageFilterOptions(items, rosterMembers),
  });
}

export function withTriageSummary(snapshot: Omit<TriageSnapshot, "summary">): TriageSnapshot {
  return {
    ...snapshot,
    summary: summarizeTriageItems(snapshot.items),
  };
}
