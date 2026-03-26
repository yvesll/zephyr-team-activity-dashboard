import {
  buildTriageFilterOptions,
  buildTriageLabelOptions,
  buildTriageSearchText,
  enrichTriagePullRequestRecord,
  registerGitHubLabels,
  withTriageSummary,
} from "@/lib/triage";
import type { TriageIssueRecord, TriagePullRequestRecord, TriageRecord, TriageSnapshot } from "@/lib/triage-types";

type DemoPrTemplate = {
  repo: string;
  title: string;
  body: string;
  author: string;
  assignees: string[];
  requestedReviewers: string[];
  labels: string[];
  reviewDecision: TriagePullRequestRecord["reviewDecision"];
  checksState: TriagePullRequestRecord["checksState"];
  isDraft?: boolean;
};

type DemoIssueTemplate = {
  repo: string;
  title: string;
  body: string;
  author: string;
  assignees: string[];
  labels: string[];
};

const COLLECTED_AT = "2026-03-26T08:30:00.000Z";
const DAY_LABELS = ["Today", "1d ago", "2d ago", "3d ago", "4d ago", "5d ago", "6d ago"] as const;

const rosterMembers = [
  { login: "alice", name: "Alice", role: "MEMBER", organization: "NXP Semiconductor" },
  { login: "bob", name: "Bob", role: "MEMBER", organization: "NXP Semiconductor" },
  { login: "frank", name: "Frank", role: "MEMBER", organization: "Acme Devices" },
  { login: "judy", name: "Judy", role: "MEMBER", organization: "NXP Semiconductor" },
  { login: "michael", name: "Michael", role: "MEMBER", organization: "NXP Semiconductor" },
  { login: "owen", name: "Owen", role: "MEMBER", organization: "Nordic Semiconductor" },
  { login: "pat", name: "Pat", role: "MEMBER", organization: "Acme Devices" },
  { login: "sofia", name: "Sofia", role: "MEMBER", organization: "Acme Devices" },
  { login: "terry", name: "Terry", role: "MEMBER", organization: "NXP Semiconductor" },
  { login: "laurenpost", name: "Lauren Post", role: "ADMIN", organization: "NXP Semiconductor" },
];

const labelDefinitions = [
  { name: "area: bluetooth", color: "1f6feb", description: "Bluetooth subsystem work" },
  { name: "area: usb", color: "0e8a16", description: "USB subsystem work" },
  { name: "area: shell", color: "c5def5", description: "Shell subsystem work" },
  { name: "area: wifi", color: "0e8a16", description: "Wi-Fi subsystem work" },
  { name: "area: power", color: "5319e7", description: "Power-management work" },
  { name: "area: build", color: "fbca04", description: "Build and tooling work" },
  { name: "area: docs", color: "0075ca", description: "Documentation work" },
  { name: "dependencies", color: "0366d6", description: "Dependency or manifest updates" },
  { name: "enhancement", color: "a2eeef", description: "Improvement request" },
  { name: "bug", color: "d73a4a", description: "Behavior is incorrect" },
  { name: "cleanup", color: "bfdadc", description: "Code cleanup" },
  { name: "documentation", color: "5319e7", description: "Docs-focused work" },
  { name: "good first issue", color: "7057ff", description: "Good onboarding issue" },
  { name: "priority: high", color: "fbca04", description: "Needs prompt attention" },
  { name: "priority: medium", color: "d4c5f9", description: "Important but not urgent" },
  { name: "platform: nxp", color: "0052cc", description: "NXP platform work" },
  { name: "platform: stm32", color: "0b63ce", description: "STM32 platform work" },
  { name: "platform: native_posix", color: "0969da", description: "native_posix platform work" },
  { name: "release-blocker", color: "b60205", description: "Blocks release progression" },
  { name: "draft", color: "6f42c1", description: "Draft work in progress" },
];

const prTemplates: DemoPrTemplate[] = [
  {
    repo: "zephyrproject-rtos/zephyr",
    title: "bluetooth: fix LE scan restart when host wakes up",
    body: "Host wakeup occasionally leaves scanning disabled after resume.",
    author: "alice",
    assignees: ["alice"],
    requestedReviewers: ["laurenpost"],
    labels: ["area: bluetooth", "bug", "priority: high"],
    reviewDecision: "approved",
    checksState: "passed",
  },
  {
    repo: "zephyrproject-rtos/zephyr",
    title: "samples: add new USB audio playback walkthrough",
    body: "Adds a denser walkthrough for the USB playback sample and test matrix.",
    author: "bob",
    assignees: [],
    requestedReviewers: ["grace", "michael"],
    labels: ["area: usb", "documentation"],
    reviewDecision: "changes_requested",
    checksState: "passed",
  },
  {
    repo: "zephyrproject-rtos/west",
    title: "manifest: support per-project default revision pinning",
    body: "Allows pinning defaults per project so workspace setup is more predictable.",
    author: "frank",
    assignees: ["frank"],
    requestedReviewers: ["sofia"],
    labels: ["dependencies", "enhancement"],
    reviewDecision: "commented",
    checksState: "other",
  },
  {
    repo: "zephyrproject-rtos/hal_nxp",
    title: "nxp: sync i.MX RT board defs with latest SDK",
    body: "Brings generated board definitions in line with the latest MCU SDK drop.",
    author: "heidi",
    assignees: ["michael"],
    requestedReviewers: ["ivan"],
    labels: ["platform: nxp", "draft"],
    reviewDecision: "none",
    checksState: "other",
    isDraft: true,
  },
  {
    repo: "zephyrproject-rtos/hostap",
    title: "wifi: clean up build flags for hostap integration",
    body: "Reduces duplicated Kconfig and cmake glue in hostap integration.",
    author: "judy",
    assignees: ["judy"],
    requestedReviewers: [],
    labels: ["area: wifi", "cleanup"],
    reviewDecision: "none",
    checksState: "passed",
  },
  {
    repo: "zephyrproject-rtos/zephyr",
    title: "power: rebalance device PM transitions during idle entry",
    body: "Makes idle entry more deterministic when multiple PM domains are active.",
    author: "owen",
    assignees: ["pat", "terry"],
    requestedReviewers: ["alice"],
    labels: ["area: power", "priority: medium"],
    reviewDecision: "approved",
    checksState: "passed",
  },
  {
    repo: "zephyrproject-rtos/zephyr",
    title: "build: split native_posix sanitizers from host coverage preset",
    body: "Separates sanitizer defaults from host coverage to make CI debugging easier.",
    author: "pat",
    assignees: [],
    requestedReviewers: ["laurenpost", "sofia"],
    labels: ["area: build", "platform: native_posix", "cleanup"],
    reviewDecision: "commented",
    checksState: "other",
  },
  {
    repo: "zephyrproject-rtos/zephyr",
    title: "docs: clarify board porting checklist for release branches",
    body: "Refactors the board-porting docs so release-branch expectations are clearer.",
    author: "sofia",
    assignees: ["laurenpost"],
    requestedReviewers: ["bob"],
    labels: ["area: docs", "documentation", "release-blocker"],
    reviewDecision: "changes_requested",
    checksState: "other",
  },
];

const issueTemplates: DemoIssueTemplate[] = [
  {
    repo: "zephyrproject-rtos/zephyr",
    title: "shell: crash after pasting long UTF-8 command sequences",
    body: "The interactive shell can crash when a long UTF-8 sequence is pasted repeatedly.",
    author: "mallory",
    assignees: ["alice"],
    labels: ["bug", "area: shell", "priority: high"],
  },
  {
    repo: "zephyrproject-rtos/zephyr",
    title: "docs: split board bring-up guide by architecture family",
    body: "Current board bring-up docs are too broad and hard to scan during onboarding.",
    author: "nick",
    assignees: [],
    labels: ["documentation", "good first issue", "area: docs"],
  },
  {
    repo: "zephyrproject-rtos/west",
    title: "manifest parser should point to offending line on YAML errors",
    body: "Line numbers would make YAML parse errors much easier to resolve.",
    author: "olivia",
    assignees: ["frank"],
    labels: ["enhancement", "dependencies"],
  },
  {
    repo: "zephyrproject-rtos/hal_nxp",
    title: "rt5xx board config drifts from SDK pin mux defaults",
    body: "Pin mux defaults no longer match the latest SDK bundle for RT5xx boards.",
    author: "peggy",
    assignees: ["michael"],
    labels: ["platform: nxp", "bug"],
  },
  {
    repo: "zephyrproject-rtos/hostap",
    title: "wifi docs miss monitor-mode caveats for hostap packaging",
    body: "Monitor-mode caveats are buried in comments and should be documented in one place.",
    author: "quentin",
    assignees: ["judy"],
    labels: ["area: wifi", "documentation"],
  },
  {
    repo: "zephyrproject-rtos/zephyr",
    title: "native_posix coverage preset over-collects generated host files",
    body: "Coverage output includes generated host files that do not help review signal.",
    author: "rachel",
    assignees: ["trent"],
    labels: ["area: build", "platform: native_posix", "cleanup"],
  },
];

function isoAt(daysAgo: number, hour: number, minute: number) {
  const date = new Date(COLLECTED_AT);
  date.setUTCDate(date.getUTCDate() - daysAgo);
  date.setUTCHours(hour, minute, 0, 0);
  return date.toISOString();
}

function buildDemoPr(template: DemoPrTemplate, dayOffset: number, slot: number): TriagePullRequestRecord {
  const number = 48000 + dayOffset * 10 + slot;
  const id = 100000 + number;
  const title = `${template.title} (${DAY_LABELS[dayOffset]})`;
  const createdAt = isoAt(dayOffset + 2 + (slot % 3), 8 + slot, 10 + dayOffset);
  const updatedAt = isoAt(dayOffset, 10 + slot * 2, 12 + dayOffset);

  return enrichTriagePullRequestRecord({
    type: "pr",
    id,
    number,
    repo: template.repo,
    title,
    url: `https://github.com/${template.repo}/pull/${number}`,
    author: template.author,
    assignees: [...template.assignees],
    requestedReviewers: [...template.requestedReviewers],
    state: "open",
    isDraft: template.isDraft ?? false,
    createdAt,
    updatedAt,
    labels: [...template.labels],
    reviewDecision: template.reviewDecision,
    checksState: template.checksState,
    searchText: buildTriageSearchText(
      title,
      template.body,
      template.labels.join(" "),
      template.author,
      template.assignees.join(" "),
      template.requestedReviewers.join(" "),
    ),
  }, rosterMembers);
}

function buildDemoIssue(template: DemoIssueTemplate, dayOffset: number, slot: number): TriageIssueRecord {
  const number = 99000 + dayOffset * 10 + slot;
  const id = 200000 + number;
  const title = `${template.title} (${DAY_LABELS[dayOffset]})`;
  const createdAt = isoAt(dayOffset + 1 + (slot % 2), 7 + slot, 22 + dayOffset);
  const updatedAt = isoAt(dayOffset, 9 + slot * 3, 35 + dayOffset);

  return {
    type: "issue",
    id,
    number,
    repo: template.repo,
    title,
    url: `https://github.com/${template.repo}/issues/${number}`,
    author: template.author,
    assignees: [...template.assignees],
    state: "open",
    createdAt,
    updatedAt,
    labels: [...template.labels],
    searchText: buildTriageSearchText(
      title,
      template.body,
      template.labels.join(" "),
      template.author,
      template.assignees.join(" "),
    ),
  };
}

function buildDemoItems(): TriageRecord[] {
  const items: TriageRecord[] = [];

  for (let dayOffset = 0; dayOffset < 7; dayOffset += 1) {
    for (let slot = 0; slot < 4; slot += 1) {
      const template = prTemplates[(dayOffset * 2 + slot) % prTemplates.length];
      items.push(buildDemoPr(template, dayOffset, slot + 1));
    }

    for (let slot = 0; slot < 3; slot += 1) {
      const template = issueTemplates[(dayOffset + slot) % issueTemplates.length];
      items.push(buildDemoIssue(template, dayOffset, slot + 1));
    }
  }

  return items.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

export function buildDemoTriageSnapshot(): TriageSnapshot {
  const items = buildDemoItems();
  const labelMetadata = new Map<string, { name: string; color: string; textColor: string; description: string | null }>();
  registerGitHubLabels(labelMetadata, labelDefinitions);

  return withTriageSummary({
    collectedAt: COLLECTED_AT,
    repos: [...new Set(items.map((item) => item.repo))].sort(),
    items,
    filterOptions: {
      ...buildTriageFilterOptions(items, rosterMembers, labelMetadata),
      labels: buildTriageLabelOptions(labelMetadata, items),
    },
  });
}
