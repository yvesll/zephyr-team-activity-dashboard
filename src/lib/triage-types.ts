export type TriageRecordType = "pr" | "issue";

export type TriageReviewDecision = "changes_requested" | "approved" | "commented" | "none";

export type TriageChecksState = "passed" | "other";

export type TriageStatusFilter = "all" | "open" | "draft";

export type TriageParticipantSource = "team" | "external";

export type TriageParticipantRole = "author" | "assignee" | "requested_reviewer";

export type TriagePriorityBand = "high" | "medium" | "low";

export type TriageAttentionState = "ready" | "blocked" | "draft" | "stale";

export type TriageLabelOption = {
  name: string;
  color: string;
  textColor: string;
  description: string | null;
  count: number;
};

export type TriageAssigneeSource = TriageParticipantSource;

export type TriageAssigneeOption = {
  login: string;
  name: string;
  role: string | null;
  organization: string | null;
  source: TriageAssigneeSource;
  count: number;
};

export type TriageParticipant = {
  login: string;
  displayName: string;
  organization: string | null;
  source: TriageParticipantSource;
  rosterRole: string | null;
  involvementRole: TriageParticipantRole;
};

export type TriageResponsibilitySignals = {
  people: string[];
  organizations: string[];
  roles: {
    author: string[];
    assignee: string[];
    requestedReviewer: string[];
  };
};

export type TriagePersonOption = {
  login: string;
  displayName: string;
  organization: string | null;
  source: TriageParticipantSource;
  rosterRole: string | null;
  involvementRoles: TriageParticipantRole[];
  count: number;
};

export type TriageOrganizationOption = {
  name: string;
  count: number;
  peopleCount: number;
  source: "team" | "external" | "mixed";
};

export type TriageScopedPriority = {
  totalPriorityScore: number;
  basePriorityScore: number;
  scopeMatchScore: number;
  priorityBand: TriagePriorityBand;
  priorityReasons: string[];
  matchedParticipants: TriageParticipant[];
};

export type TriageLoadRow = {
  id: string;
  label: string;
  description: string;
  prCount: number;
  loadScore: number;
  readyCount: number;
  blockedCount: number;
  draftCount: number;
  source: "team" | "external" | "mixed";
  organization: string | null;
  login: string | null;
  involvementRoles: TriageParticipantRole[];
};

export type TriageAssigneeGroup = {
  id: string;
  label: string;
  description: string;
  assignees: string[];
  includeUnassigned: boolean;
  count: number;
};

export type TriagePullRequestRecord = {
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
  reviewDecision: TriageReviewDecision;
  checksState: TriageChecksState;
  searchText: string;
  participants?: TriageParticipant[];
  basePriorityScore?: number;
  basePriorityBand?: TriagePriorityBand;
  basePriorityReasons?: string[];
  attentionState?: TriageAttentionState;
  responsibilitySignals?: TriageResponsibilitySignals;
};

export type TriageIssueRecord = {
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
  searchText: string;
};

export type TriageRecord = TriagePullRequestRecord | TriageIssueRecord;

export type TriageSummary = {
  totalItems: number;
  totalPrs: number;
  totalIssues: number;
  draftPrs: number;
  reviewablePrs: number;
  blockedPrs: number;
  passedChecksPrs: number;
};

export type TriageSnapshot = {
  collectedAt: string;
  repos: string[];
  items: TriageRecord[];
  filterOptions: {
    repos: string[];
    labels: TriageLabelOption[];
    assignees: TriageAssigneeOption[];
    assigneeGroups: TriageAssigneeGroup[];
    people?: TriagePersonOption[];
    organizations?: TriageOrganizationOption[];
  };
  summary: TriageSummary;
};

export type TriageTypeFilter = "all" | TriageRecordType;

export type TriageReviewFilter = "all" | TriageReviewDecision;

export type TriageFilters = {
  repo: string;
  type: TriageTypeFilter;
  status: TriageStatusFilter;
  checks: "all" | TriageChecksState;
  review: TriageReviewFilter;
  assignees: string[];
  includeUnassigned: boolean;
  labelInclude: string[];
  labelExclude: string[];
  keyword: string;
  people: string[];
  organizations: string[];
};

export type TriageFocusAssignee = {
  login: string | null;
  name: string;
  role: string | null;
  organization: string | null;
  source: TriageAssigneeSource | "none";
  count: number;
};

export type TriageFocusInsights = {
  assignees: TriageFocusAssignee[];
  labels: TriageLabelOption[];
};
