"use client";

import clsx from "clsx";
import { formatDistanceToNow, formatDistanceToNowStrict, formatISO9075 } from "date-fns";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";

import { ActivityPageNav } from "@/components/activity-page-nav";
import { withBasePath } from "@/lib/base-path";
import {
  DEFAULT_TRIAGE_FILTERS,
  buildScopedPriority,
  buildTriageFocusInsights,
  buildTriageLoadRows,
  filterTriageItems,
  isBlockedPr,
  isReviewablePr,
  snapshotSupportsResponsibilityPriority,
  sortTriagePullRequestsByPriority,
  summarizeTriageItems,
  withTriageSummary,
} from "@/lib/triage";
import { buildDemoTriageSnapshot } from "@/lib/triage-demo-data";
import { buildTriageHref, parseTriageFilters } from "@/lib/triage-filters";
import type {
  TriageAssigneeGroup,
  TriageAssigneeOption,
  TriageFilters,
  TriageFocusAssignee,
  TriageLabelOption,
  TriageLoadRow,
  TriageOrganizationOption,
  TriagePersonOption,
  TriagePullRequestRecord,
  TriageRecord,
  TriageScopedPriority,
  TriageSnapshot,
} from "@/lib/triage-types";

let cachedSnapshot: TriageSnapshot | null = null;
const EMPTY_LABEL_OPTIONS: TriageLabelOption[] = [];
const EMPTY_ASSIGNEE_OPTIONS: TriageAssigneeOption[] = [];
const EMPTY_ASSIGNEE_GROUPS: TriageAssigneeGroup[] = [];
const EMPTY_PERSON_OPTIONS: TriagePersonOption[] = [];
const EMPTY_ORGANIZATION_OPTIONS: TriageOrganizationOption[] = [];

function buildFiltersFromSearchParams(searchParams: URLSearchParams) {
  return parseTriageFilters({
    repo: searchParams.get("repo") ?? undefined,
    type: searchParams.get("type") ?? undefined,
    status: searchParams.get("status") ?? undefined,
    checks: searchParams.get("checks") ?? undefined,
    review: searchParams.get("review") ?? undefined,
    assignee: searchParams.getAll("assignee"),
    unassigned: searchParams.get("unassigned") ?? undefined,
    labelInclude: searchParams.getAll("labelInclude"),
    labelExclude: searchParams.getAll("labelExclude"),
    q: searchParams.get("q") ?? undefined,
    person: searchParams.getAll("person"),
    organization: searchParams.getAll("organization"),
  });
}

function normalizeSnapshot(snapshot: TriageSnapshot): TriageSnapshot {
  return withTriageSummary({
    ...snapshot,
    filterOptions: {
      ...snapshot.filterOptions,
      people: snapshot.filterOptions.people ?? [],
      organizations: snapshot.filterOptions.organizations ?? [],
    },
  });
}

function repoShortName(repo: string) {
  return repo.split("/").at(-1) ?? repo;
}

function toSortedUnique(values: string[]) {
  return Array.from(new Set(values)).sort((left, right) => left.localeCompare(right));
}

function toggleSelection(current: string[], next: string) {
  const set = new Set(current);
  if (set.has(next)) {
    set.delete(next);
  } else {
    set.add(next);
  }

  return toSortedUnique([...set]);
}

function reviewDecisionLabel(record: TriagePullRequestRecord) {
  switch (record.reviewDecision) {
    case "changes_requested":
      return "Changes requested";
    case "approved":
      return "Approved";
    case "commented":
      return "Commented";
    case "none":
      return "No reviews";
  }
}

function statusLabel(record: TriageRecord) {
  if (record.type === "issue") {
    return "Open issue";
  }

  return record.isDraft ? "Draft PR" : "Open PR";
}

function statusTone(record: TriageRecord) {
  if (record.type === "issue") {
    return "issue";
  }

  return record.isDraft ? "draft" : "pr";
}

function reviewTone(record: TriagePullRequestRecord) {
  switch (record.reviewDecision) {
    case "changes_requested":
      return "changes";
    case "approved":
      return "approved";
    case "commented":
      return "commented";
    case "none":
      return "muted";
  }
}

function checksTone(record: TriagePullRequestRecord) {
  return record.checksState === "passed" ? "approved" : "changes";
}

function labelSummary(selected: string[], fallback: string) {
  if (selected.length === 0) {
    return fallback;
  }

  if (selected.length === 1) {
    return selected[0];
  }

  return `${selected.length} selected`;
}

function assigneeOptionLabel(option: TriageAssigneeOption) {
  return option.name && option.name !== option.login
    ? `${option.name} (@${option.login})`
    : `@${option.login}`;
}

function assigneeMetaLabel(option: TriageAssigneeOption) {
  const parts = [
    option.organization,
    option.source === "team" ? "Team" : "External",
    option.role,
  ].filter(Boolean);

  return parts.join(" · ");
}

function assigneeSummary(selected: string[], includeUnassigned: boolean, options: TriageAssigneeOption[]) {
  const selectedOptions = options.filter((option) => selected.includes(option.login));

  if (selectedOptions.length === 0) {
    return includeUnassigned ? "Unassigned only" : "All assignees";
  }

  if (selectedOptions.length === 1 && !includeUnassigned) {
    return assigneeOptionLabel(selectedOptions[0]);
  }

  const base = `${selectedOptions.length} selected`;
  return includeUnassigned ? `${base} + unassigned` : base;
}

function isAssigneeGroupActive(filters: TriageFilters, group: TriageAssigneeGroup) {
  if (filters.includeUnassigned !== group.includeUnassigned) {
    return false;
  }

  if (filters.assignees.length !== group.assignees.length) {
    return false;
  }

  const current = [...filters.assignees].sort();
  const target = [...group.assignees].sort();
  return current.every((login, index) => login === target[index]);
}

function formatPersonLabel(option: TriagePersonOption) {
  return option.displayName !== option.login
    ? `${option.displayName} (@${option.login})`
    : `@${option.login}`;
}

function formatPersonMeta(option: TriagePersonOption) {
  const roleText = option.involvementRoles
    .map((role) => {
      if (role === "requested_reviewer") return "Requested reviewer";
      if (role === "assignee") return "Assignee";
      return "Author";
    })
    .join(", ");

  return [
    option.organization,
    option.source === "team" ? "Team" : "External",
    option.rosterRole,
    roleText,
  ].filter(Boolean).join(" · ");
}

function formatOrganizationMeta(option: TriageOrganizationOption) {
  return [
    `${option.peopleCount} people`,
    option.source === "mixed" ? "Mixed" : option.source === "team" ? "Team" : "External",
  ].join(" · ");
}

function scopeSummary(selected: string[], fallback: string) {
  if (selected.length === 0) {
    return fallback;
  }

  if (selected.length === 1) {
    return selected[0];
  }

  return `${selected.length} selected`;
}

function summarizeLogins(logins: string[], expanded: boolean, emptyLabel: string, prefix: string) {
  if (logins.length === 0) {
    return emptyLabel;
  }

  if (expanded || logins.length <= 2) {
    return `${prefix}${logins.map((login) => `@${login}`).join(", ")}`;
  }

  return `${prefix}${logins.slice(0, 2).map((login) => `@${login}`).join(", ")} +${logins.length - 2}`;
}

function visibleLabels(labels: string[], expanded: boolean) {
  if (expanded || labels.length <= 3) {
    return labels;
  }

  return labels.slice(0, 3);
}

function itemNeedsExpansion(item: TriageRecord) {
  return item.title.length > 88
    || item.labels.length > 3
    || item.assignees.length > 2
    || (item.type === "pr" && item.requestedReviewers.length > 2);
}

function priorityBandTone(priority: TriageScopedPriority) {
  if (priority.priorityBand === "high") {
    return "changes";
  }

  if (priority.priorityBand === "medium") {
    return "commented";
  }

  return "muted";
}

function highlightTone(record: TriagePullRequestRecord) {
  if (record.isDraft) {
    return "draft";
  }

  if (isBlockedPr(record)) {
    return "blocked";
  }

  if (isReviewablePr(record)) {
    return "reviewable";
  }

  return undefined;
}

function matchedKeySet(priority: TriageScopedPriority) {
  return new Set(priority.matchedParticipants.map((participant) => `${participant.involvementRole}:${participant.login.toLowerCase()}`));
}

function roleParticipants(record: TriagePullRequestRecord, role: "author" | "assignee" | "requested_reviewer") {
  return (record.participants ?? []).filter((participant) => participant.involvementRole === role);
}

function scopeReasonList(record: TriagePullRequestRecord, priority: TriageScopedPriority) {
  const baseReasons = new Set(record.basePriorityReasons ?? []);
  return priority.priorityReasons.filter((reason) => !baseReasons.has(reason));
}

function LabelChip({ label }: { label: TriageLabelOption | undefined }) {
  if (!label) {
    return <span className="triage-label-chip triage-label-chip-fallback">Unknown label</span>;
  }

  return (
    <span
      className="triage-label-chip"
      style={{
        backgroundColor: `#${label.color}`,
        color: label.textColor,
        borderColor: `#${label.color}`,
      }}
      title={label.description ?? label.name}
    >
      {label.name}
    </span>
  );
}

type SearchableLabelMultiSelectProps = {
  label: string;
  options: TriageLabelOption[];
  selected: string[];
  emptyLabel: string;
  onChange: (next: string[]) => void;
};

type SearchableAssigneeMultiSelectProps = {
  options: TriageAssigneeOption[];
  selected: string[];
  includeUnassigned: boolean;
  onChange: (next: { assignees: string[]; includeUnassigned: boolean }) => void;
};

type SearchablePeopleMultiSelectProps = {
  options: TriagePersonOption[];
  selected: string[];
  onChange: (next: string[]) => void;
};

type SearchableOrganizationMultiSelectProps = {
  options: TriageOrganizationOption[];
  selected: string[];
  onChange: (next: string[]) => void;
};

function SearchableAssigneeMultiSelect({
  options,
  selected,
  includeUnassigned,
  onChange,
}: SearchableAssigneeMultiSelectProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const labelId = useId();
  const panelId = useId();

  const visibleOptions = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    if (!normalizedQuery) {
      return options;
    }

    return options.filter((option) => {
      const haystack = `${option.login} ${option.name} ${option.role ?? ""} ${option.source}`.toLowerCase();
      return haystack.includes(normalizedQuery);
    });
  }, [options, query]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    function handlePointerDown(event: PointerEvent) {
      if (!(event.target instanceof Node)) {
        return;
      }

      if (!rootRef.current?.contains(event.target)) {
        setIsOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setIsOpen(false);
        triggerRef.current?.focus();
      }
    }

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  return (
    <div className="filter-field" ref={rootRef}>
      <span id={labelId}>Assignees</span>
      <div className={clsx("filter-dropdown", isOpen && "is-open")}>
        <button
          ref={triggerRef}
          type="button"
          className="filter-dropdown-trigger"
          aria-controls={panelId}
          aria-expanded={isOpen}
          aria-labelledby={labelId}
          onClick={() => setIsOpen((open) => !open)}
        >
          <span>{assigneeSummary(selected, includeUnassigned, options)}</span>
          <span className="filter-dropdown-caret" aria-hidden="true">▾</span>
        </button>

        <div
          id={panelId}
          className="filter-dropdown-panel triage-dropdown-panel"
          role="group"
          aria-labelledby={labelId}
          hidden={!isOpen}
        >
          <input
            className="filter-text-input"
            type="search"
            value={query}
            placeholder="Search assignees"
            onChange={(event) => setQuery(event.target.value)}
          />
          <label className="triage-toggle-row">
            <input
              type="checkbox"
              checked={includeUnassigned}
              onChange={(event) => onChange({ assignees: selected, includeUnassigned: event.target.checked })}
            />
            <span>Include unassigned items</span>
          </label>
          <div className="triage-dropdown-actions">
            <button
              type="button"
              className="secondary-button triage-dropdown-button"
              disabled={visibleOptions.length === 0}
              onClick={() => onChange({
                assignees: toSortedUnique([...selected, ...visibleOptions.map((option) => option.login)]),
                includeUnassigned,
              })}
            >
              Select visible
            </button>
            <button
              type="button"
              className="ghost-button triage-dropdown-button"
              disabled={selected.length === 0 && !includeUnassigned}
              onClick={() => onChange({ assignees: [], includeUnassigned: false })}
            >
              Clear
            </button>
          </div>
          <div className="filter-dropdown-options triage-assignee-options">
            {visibleOptions.length === 0 ? (
              <p className="triage-empty-copy">No assignees matched this search.</p>
            ) : (
              visibleOptions.map((option) => (
                <label key={option.login} className="triage-assignee-option">
                  <input
                    type="checkbox"
                    checked={selected.includes(option.login)}
                    onChange={() => onChange({
                      assignees: toggleSelection(selected, option.login),
                      includeUnassigned,
                    })}
                  />
                  <div className="triage-item-cell">
                    <span>{assigneeOptionLabel(option)}</span>
                    <span className="triage-subtle">{assigneeMetaLabel(option)}</span>
                  </div>
                  <span className="triage-label-option-count">{option.count}</span>
                </label>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function SearchablePeopleMultiSelect({ options, selected, onChange }: SearchablePeopleMultiSelectProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const labelId = useId();
  const panelId = useId();

  const visibleOptions = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    if (!normalizedQuery) {
      return options;
    }

    return options.filter((option) => {
      const haystack = `${option.login} ${option.displayName} ${option.organization ?? ""}`.toLowerCase();
      return haystack.includes(normalizedQuery);
    });
  }, [options, query]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    function handlePointerDown(event: PointerEvent) {
      if (!(event.target instanceof Node)) {
        return;
      }

      if (!rootRef.current?.contains(event.target)) {
        setIsOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setIsOpen(false);
        triggerRef.current?.focus();
      }
    }

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  return (
    <div className="filter-field" ref={rootRef}>
      <span id={labelId}>People scope</span>
      <div className={clsx("filter-dropdown", isOpen && "is-open")}>
        <button
          ref={triggerRef}
          type="button"
          className="filter-dropdown-trigger"
          aria-controls={panelId}
          aria-expanded={isOpen}
          aria-labelledby={labelId}
          onClick={() => setIsOpen((open) => !open)}
        >
          <span>{scopeSummary(selected, "All people")}</span>
          <span className="filter-dropdown-caret" aria-hidden="true">▾</span>
        </button>

        <div
          id={panelId}
          className="filter-dropdown-panel triage-dropdown-panel"
          role="group"
          aria-labelledby={labelId}
          hidden={!isOpen}
        >
          <input
            className="filter-text-input"
            type="search"
            value={query}
            placeholder="Search people"
            onChange={(event) => setQuery(event.target.value)}
          />
          <div className="triage-dropdown-actions">
            <button
              type="button"
              className="secondary-button triage-dropdown-button"
              disabled={visibleOptions.length === 0}
              onClick={() => onChange(toSortedUnique([...selected, ...visibleOptions.map((option) => option.login)]))}
            >
              Select visible
            </button>
            <button
              type="button"
              className="ghost-button triage-dropdown-button"
              disabled={selected.length === 0}
              onClick={() => onChange([])}
            >
              Clear
            </button>
          </div>
          <div className="filter-dropdown-options triage-assignee-options">
            {visibleOptions.length === 0 ? (
              <p className="triage-empty-copy">No people matched this search.</p>
            ) : (
              visibleOptions.map((option) => (
                <label key={option.login} className="triage-assignee-option">
                  <input
                    type="checkbox"
                    checked={selected.includes(option.login)}
                    onChange={() => onChange(toggleSelection(selected, option.login))}
                  />
                  <div className="triage-item-cell">
                    <span>{formatPersonLabel(option)}</span>
                    <span className="triage-subtle">{formatPersonMeta(option)}</span>
                  </div>
                  <span className="triage-label-option-count">{option.count}</span>
                </label>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function SearchableOrganizationMultiSelect({ options, selected, onChange }: SearchableOrganizationMultiSelectProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const labelId = useId();
  const panelId = useId();

  const visibleOptions = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    if (!normalizedQuery) {
      return options;
    }

    return options.filter((option) => option.name.toLowerCase().includes(normalizedQuery));
  }, [options, query]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    function handlePointerDown(event: PointerEvent) {
      if (!(event.target instanceof Node)) {
        return;
      }

      if (!rootRef.current?.contains(event.target)) {
        setIsOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setIsOpen(false);
        triggerRef.current?.focus();
      }
    }

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  return (
    <div className="filter-field" ref={rootRef}>
      <span id={labelId}>Organization scope</span>
      <div className={clsx("filter-dropdown", isOpen && "is-open")}>
        <button
          ref={triggerRef}
          type="button"
          className="filter-dropdown-trigger"
          aria-controls={panelId}
          aria-expanded={isOpen}
          aria-labelledby={labelId}
          onClick={() => setIsOpen((open) => !open)}
        >
          <span>{scopeSummary(selected, "All organizations")}</span>
          <span className="filter-dropdown-caret" aria-hidden="true">▾</span>
        </button>

        <div
          id={panelId}
          className="filter-dropdown-panel triage-dropdown-panel"
          role="group"
          aria-labelledby={labelId}
          hidden={!isOpen}
        >
          <input
            className="filter-text-input"
            type="search"
            value={query}
            placeholder="Search organizations"
            onChange={(event) => setQuery(event.target.value)}
          />
          <div className="triage-dropdown-actions">
            <button
              type="button"
              className="secondary-button triage-dropdown-button"
              disabled={visibleOptions.length === 0}
              onClick={() => onChange(toSortedUnique([...selected, ...visibleOptions.map((option) => option.name)]))}
            >
              Select visible
            </button>
            <button
              type="button"
              className="ghost-button triage-dropdown-button"
              disabled={selected.length === 0}
              onClick={() => onChange([])}
            >
              Clear
            </button>
          </div>
          <div className="filter-dropdown-options triage-assignee-options">
            {visibleOptions.length === 0 ? (
              <p className="triage-empty-copy">No organizations matched this search.</p>
            ) : (
              visibleOptions.map((option) => (
                <label key={option.name} className="triage-assignee-option">
                  <input
                    type="checkbox"
                    checked={selected.includes(option.name)}
                    onChange={() => onChange(toggleSelection(selected, option.name))}
                  />
                  <div className="triage-item-cell">
                    <span>{option.name}</span>
                    <span className="triage-subtle">{formatOrganizationMeta(option)}</span>
                  </div>
                  <span className="triage-label-option-count">{option.count}</span>
                </label>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function SearchableLabelMultiSelect({
  label,
  options,
  selected,
  emptyLabel,
  onChange,
}: SearchableLabelMultiSelectProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const labelId = useId();
  const panelId = useId();

  const visibleOptions = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    if (!normalizedQuery) {
      return options;
    }

    return options.filter((option) => option.name.toLowerCase().includes(normalizedQuery));
  }, [options, query]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    function handlePointerDown(event: PointerEvent) {
      if (!(event.target instanceof Node)) {
        return;
      }

      if (!rootRef.current?.contains(event.target)) {
        setIsOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setIsOpen(false);
        triggerRef.current?.focus();
      }
    }

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  return (
    <div className="filter-field" ref={rootRef}>
      <span id={labelId}>{label}</span>
      <div className={clsx("filter-dropdown", isOpen && "is-open")}>
        <button
          ref={triggerRef}
          type="button"
          className="filter-dropdown-trigger"
          aria-controls={panelId}
          aria-expanded={isOpen}
          aria-labelledby={labelId}
          onClick={() => setIsOpen((open) => !open)}
        >
          <span>{labelSummary(selected, emptyLabel)}</span>
          <span className="filter-dropdown-caret" aria-hidden="true">▾</span>
        </button>

        <div
          id={panelId}
          className="filter-dropdown-panel triage-dropdown-panel"
          role="group"
          aria-labelledby={labelId}
          hidden={!isOpen}
        >
          <input
            className="filter-text-input"
            type="search"
            value={query}
            placeholder="Search labels"
            onChange={(event) => setQuery(event.target.value)}
          />
          <div className="triage-dropdown-actions">
            <button
              type="button"
              className="secondary-button triage-dropdown-button"
              disabled={visibleOptions.length === 0}
              onClick={() => onChange(toSortedUnique([...selected, ...visibleOptions.map((option) => option.name)]))}
            >
              Select visible
            </button>
            <button
              type="button"
              className="ghost-button triage-dropdown-button"
              disabled={selected.length === 0}
              onClick={() => onChange([])}
            >
              Clear
            </button>
          </div>
          <div className="filter-dropdown-options triage-label-options">
            {visibleOptions.length === 0 ? (
              <p className="triage-empty-copy">No labels matched this search.</p>
            ) : (
              visibleOptions.map((option) => (
                <label key={option.name} className="triage-label-option">
                  <input
                    type="checkbox"
                    checked={selected.includes(option.name)}
                    onChange={() => onChange(toggleSelection(selected, option.name))}
                  />
                  <LabelChip label={option} />
                  <span className="triage-label-option-count">{option.count}</span>
                </label>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

type FilterChipGroupProps<T extends string> = {
  label: string;
  options: Array<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
};

function FilterChipGroup<T extends string>({ label, options, value, onChange }: FilterChipGroupProps<T>) {
  return (
    <div className="filter-field triage-chip-group">
      <span>{label}</span>
      <div className="triage-chip-row">
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            className={clsx("activity-page-link", value === option.value && "active")}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function FocusPeopleList({ items }: { items: TriageFocusAssignee[] }) {
  if (items.length === 0) {
    return <p className="triage-empty-copy">No assignee concentration in the current slice.</p>;
  }

  return (
    <div className="triage-focus-list">
      {items.map((item) => (
        <div key={item.login ?? "unassigned"} className="triage-focus-item">
          <div className="triage-item-cell">
            <strong>{item.login ? (item.name !== item.login ? `${item.name} (@${item.login})` : `@${item.login}`) : item.name}</strong>
            <span className="triage-subtle">
              {item.source === "none"
                ? "No assignee"
                : [item.organization, item.source === "team" ? "Team" : "External", item.role].filter(Boolean).join(" · ")}
            </span>
          </div>
          <span className="triage-focus-count">{item.count}</span>
        </div>
      ))}
    </div>
  );
}

function FocusLabelsList({ items }: { items: TriageLabelOption[] }) {
  if (items.length === 0) {
    return <p className="triage-empty-copy">No labels matched the current slice.</p>;
  }

  return (
    <div className="triage-focus-list">
      {items.map((item) => (
        <div key={item.name} className="triage-focus-item">
          <LabelChip label={item} />
          <span className="triage-focus-count">{item.count}</span>
        </div>
      ))}
    </div>
  );
}

function ScopeLoadPanel({
  title,
  eyebrow,
  rows,
  selected,
  onToggle,
}: {
  title: string;
  eyebrow: string;
  rows: TriageLoadRow[];
  selected: string[];
  onToggle: (value: string) => void;
}) {
  return (
    <article className="panel">
      <div className="panel-header compact">
        <div>
          <p className="eyebrow">{eyebrow}</p>
          <h2>{title}</h2>
        </div>
        <span className="triage-subtle">Current PR slice</span>
      </div>
      {rows.length === 0 ? (
        <p className="triage-empty-copy">No matching PR responsibility in the current slice.</p>
      ) : (
        <div className="triage-load-list">
          {rows.map((row) => {
            const activeValue = row.login ?? row.label;
            const isActive = selected.includes(activeValue);

            return (
              <button
                key={row.id}
                type="button"
                className={clsx("triage-load-row", isActive && "is-active")}
                onClick={() => onToggle(activeValue)}
              >
                <div className="triage-item-cell">
                  <strong>{row.label}</strong>
                  <span className="triage-subtle">{row.description}</span>
                </div>
                <div className="triage-load-metrics">
                  <span className="triage-load-pill">{row.prCount} PRs</span>
                  <span className="triage-load-pill">Score {row.loadScore}</span>
                  <span className="triage-load-pill">{row.readyCount} ready</span>
                  <span className="triage-load-pill">{row.blockedCount} blocked</span>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </article>
  );
}

function LegacyTriageTable({
  items,
  labelOptions,
}: {
  items: TriageRecord[];
  labelOptions: TriageLabelOption[];
}) {
  const labelLookup = useMemo(
    () => new Map(labelOptions.map((option) => [option.name, option])),
    [labelOptions],
  );
  const [expandedRows, setExpandedRows] = useState<Set<string>>(new Set());

  function toggleRow(rowId: string) {
    setExpandedRows((current) => {
      const next = new Set(current);
      if (next.has(rowId)) {
        next.delete(rowId);
      } else {
        next.add(rowId);
      }
      return next;
    });
  }

  return (
    <div className="table-wrap">
      <table className="triage-table">
        <thead>
          <tr>
            <th>Item</th>
            <th>Status</th>
            <th>Owners</th>
            <th>Review</th>
            <th>Checks</th>
            <th>Labels</th>
            <th>Updated</th>
            <th>Repo</th>
          </tr>
        </thead>
        <tbody>
          {items.length === 0 ? (
            <tr>
              <td colSpan={8} className="empty-state-cell">
                No open issues or pull requests matched the current triage filters.
              </td>
            </tr>
          ) : (
            items.map((item) => {
              const rowId = `${item.type}-${item.id}`;
              const isExpanded = expandedRows.has(rowId);
              const canExpand = itemNeedsExpansion(item);

              return (
                <tr
                  key={rowId}
                  data-triage-highlight={
                    item.type === "pr"
                      ? highlightTone(item)
                      : undefined
                  }
                  data-triage-expanded={isExpanded ? "true" : "false"}
                >
                  <td>
                    <div className="triage-item-cell">
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noreferrer"
                        className={clsx("table-link", "triage-title-link", !isExpanded && canExpand && "triage-title-link-clamped")}
                      >
                        {item.title}
                      </a>
                      <span className="triage-subtle">
                        #{item.number} opened by @{item.author}
                      </span>
                      {canExpand && (
                        <button
                          type="button"
                          className="triage-expand-button"
                          onClick={() => toggleRow(rowId)}
                          aria-expanded={isExpanded}
                        >
                          {isExpanded ? "Collapse details" : "Expand details"}
                        </button>
                      )}
                    </div>
                  </td>
                  <td>
                    <div className="triage-token-stack">
                      <span className={clsx("triage-token", `triage-token-${statusTone(item)}`)}>
                        {item.type === "pr" ? "PR" : "Issue"}
                      </span>
                      <span className="triage-subtle">{statusLabel(item)}</span>
                    </div>
                  </td>
                  <td>
                    <div className="triage-item-cell">
                      <span className="triage-subtle">
                        {summarizeLogins(item.assignees, isExpanded, "No assignees", "Assignees: ")}
                      </span>
                      {item.type === "pr" && (
                        <span className="triage-subtle">
                          {summarizeLogins(item.requestedReviewers, isExpanded, "No requested reviewers", "Requested: ")}
                        </span>
                      )}
                    </div>
                  </td>
                  <td>
                    {item.type === "pr" ? (
                      <span className={clsx("triage-token", `triage-token-${reviewTone(item)}`)}>
                        {reviewDecisionLabel(item)}
                      </span>
                    ) : (
                      <span className="triage-subtle">—</span>
                    )}
                  </td>
                  <td>
                    {item.type === "pr" ? (
                      <span className={clsx("triage-token", `triage-token-${checksTone(item)}`)}>
                        {item.checksState === "passed" ? "Passed" : "Other"}
                      </span>
                    ) : (
                      <span className="triage-subtle">—</span>
                    )}
                  </td>
                  <td>
                    <div className={clsx("triage-label-list", !isExpanded && canExpand && "triage-label-list-collapsed")}>
                      {item.labels.length > 0 ? (
                        <>
                          {visibleLabels(item.labels, isExpanded).map((label) => (
                            <LabelChip key={`${item.type}-${item.id}-${label}`} label={labelLookup.get(label)} />
                          ))}
                          {!isExpanded && item.labels.length > 3 && (
                            <span className="triage-label-chip triage-label-chip-fallback">+{item.labels.length - 3} more</span>
                          )}
                        </>
                      ) : (
                        <span className="triage-subtle">—</span>
                      )}
                    </div>
                  </td>
                  <td>
                    <div className="triage-item-cell">
                      <span>{formatDistanceToNowStrict(new Date(item.updatedAt), { addSuffix: true })}</span>
                      <span className="triage-subtle">{formatISO9075(new Date(item.updatedAt))}</span>
                    </div>
                  </td>
                  <td>{repoShortName(item.repo)}</td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}

function ResponsibilityCell({
  record,
  priority,
}: {
  record: TriagePullRequestRecord;
  priority: TriageScopedPriority;
}) {
  const activeKeys = matchedKeySet(priority);
  const author = roleParticipants(record, "author");
  const assignees = roleParticipants(record, "assignee");
  const requestedReviewers = roleParticipants(record, "requested_reviewer");

  function renderParticipantLine(label: string, participants: typeof author, emptyLabel: string) {
    return (
      <div className="triage-item-cell">
        <span className="triage-subtle">{label}</span>
        {participants.length === 0 ? (
          <span className="triage-subtle">{emptyLabel}</span>
        ) : (
          <div className="triage-people-list">
            {participants.map((participant) => (
              <span
                key={`${participant.involvementRole}:${participant.login}`}
                className={clsx(
                  "triage-person-pill",
                  activeKeys.has(`${participant.involvementRole}:${participant.login.toLowerCase()}`) && "is-active",
                )}
                title={[participant.displayName, participant.organization, participant.source === "team" ? "Team" : "External"].filter(Boolean).join(" · ")}
              >
                @{participant.login}
              </span>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="triage-item-cell">
      {renderParticipantLine("Author", author, "No author metadata")}
      {renderParticipantLine("Assignees", assignees, "No assignees")}
      {renderParticipantLine("Requested", requestedReviewers, "No requested reviewers")}
    </div>
  );
}

function WhyNowCell({ record }: { record: TriagePullRequestRecord }) {
  const reasons = record.basePriorityReasons ?? [];

  if (reasons.length === 0) {
    return <span className="triage-subtle">—</span>;
  }

  return (
    <div className="triage-label-list">
      {reasons.map((reason) => (
        <span
          key={reason}
          className={clsx(
            "triage-token",
            reason === "Ready for review" && "triage-token-approved",
            (reason === "Changes requested" || reason === "Checks need attention") && "triage-token-changes",
            reason === "Draft" && "triage-token-muted",
            reason === "Stale" && "triage-token-commented",
          )}
        >
          {reason}
        </span>
      ))}
    </div>
  );
}

function PriorityQueueTable({
  items,
  labelOptions,
  priorities,
}: {
  items: TriagePullRequestRecord[];
  labelOptions: TriageLabelOption[];
  priorities: Map<number, TriageScopedPriority>;
}) {
  const labelLookup = useMemo(
    () => new Map(labelOptions.map((option) => [option.name, option])),
    [labelOptions],
  );

  return (
    <div className="table-wrap">
      <table className="triage-table triage-priority-table">
        <thead>
          <tr>
            <th>Priority</th>
            <th>PR</th>
            <th>Responsibility</th>
            <th>Why now</th>
            <th>Labels</th>
            <th>Updated</th>
            <th>Repo</th>
          </tr>
        </thead>
        <tbody>
          {items.length === 0 ? (
            <tr>
              <td colSpan={7} className="empty-state-cell">
                No pull requests matched the current triage filters.
              </td>
            </tr>
          ) : (
            items.map((item) => {
              const priority = priorities.get(item.id);
              if (!priority) {
                return null;
              }

              const scopeReasons = scopeReasonList(item, priority);

              return (
                <tr key={item.id} data-triage-highlight={highlightTone(item)}>
                  <td>
                    <div className="triage-item-cell">
                      <div className="triage-priority-head">
                        <span className={clsx("triage-token", `triage-token-${priorityBandTone(priority)}`)}>
                          {priority.priorityBand}
                        </span>
                        <strong className="triage-priority-score">{priority.totalPriorityScore}</strong>
                      </div>
                      <span className="triage-subtle">
                        Base {priority.basePriorityScore}
                        {priority.scopeMatchScore > 0 ? ` + scope ${priority.scopeMatchScore}` : ""}
                      </span>
                      {scopeReasons.length > 0 && (
                        <div className="triage-item-cell">
                          {scopeReasons.map((reason) => (
                            <span key={`${item.id}-${reason}`} className="triage-subtle">
                              {reason}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </td>
                  <td>
                    <div className="triage-item-cell">
                      <a href={item.url} target="_blank" rel="noreferrer" className="table-link triage-title-link">
                        {item.title}
                      </a>
                      <span className="triage-subtle">
                        #{item.number} opened by @{item.author}
                      </span>
                    </div>
                  </td>
                  <td><ResponsibilityCell record={item} priority={priority} /></td>
                  <td><WhyNowCell record={item} /></td>
                  <td>
                    <div className="triage-label-list">
                      {item.labels.length > 0 ? (
                        item.labels.map((label) => (
                          <LabelChip key={`${item.id}-${label}`} label={labelLookup.get(label)} />
                        ))
                      ) : (
                        <span className="triage-subtle">—</span>
                      )}
                    </div>
                  </td>
                  <td>
                    <div className="triage-item-cell">
                      <span>{formatDistanceToNowStrict(new Date(item.updatedAt), { addSuffix: true })}</span>
                      <span className="triage-subtle">{formatISO9075(new Date(item.updatedAt))}</span>
                    </div>
                  </td>
                  <td>{repoShortName(item.repo)}</td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}

function IssueQueueTable({
  items,
  labelOptions,
}: {
  items: TriageRecord[];
  labelOptions: TriageLabelOption[];
}) {
  const labelLookup = useMemo(
    () => new Map(labelOptions.map((option) => [option.name, option])),
    [labelOptions],
  );

  return (
    <div className="table-wrap">
      <table className="triage-table">
        <thead>
          <tr>
            <th>Issue</th>
            <th>Assignees</th>
            <th>Labels</th>
            <th>Updated</th>
            <th>Repo</th>
          </tr>
        </thead>
        <tbody>
          {items.length === 0 ? (
            <tr>
              <td colSpan={5} className="empty-state-cell">
                No issues matched the current triage filters.
              </td>
            </tr>
          ) : (
            items.map((item) => (
              <tr key={item.id}>
                <td>
                  <div className="triage-item-cell">
                    <a href={item.url} target="_blank" rel="noreferrer" className="table-link triage-title-link">
                      {item.title}
                    </a>
                    <span className="triage-subtle">
                      #{item.number} opened by @{item.author}
                    </span>
                  </div>
                </td>
                <td className="triage-subtle">
                  {item.assignees.length > 0 ? item.assignees.map((login) => `@${login}`).join(", ") : "No assignees"}
                </td>
                <td>
                  <div className="triage-label-list">
                    {item.labels.length > 0 ? (
                      item.labels.map((label) => (
                        <LabelChip key={`${item.id}-${label}`} label={labelLookup.get(label)} />
                      ))
                    ) : (
                      <span className="triage-subtle">—</span>
                    )}
                  </div>
                </td>
                <td>
                  <div className="triage-item-cell">
                    <span>{formatDistanceToNowStrict(new Date(item.updatedAt), { addSuffix: true })}</span>
                    <span className="triage-subtle">{formatISO9075(new Date(item.updatedAt))}</span>
                  </div>
                </td>
                <td>{repoShortName(item.repo)}</td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

export function TriageDashboardPage() {
  const searchParams = useSearchParams();
  const parsedFilters = useMemo(() => buildFiltersFromSearchParams(searchParams), [searchParams]);
  const [filters, setFilters] = useState<TriageFilters>(parsedFilters);
  const [snapshot, setSnapshot] = useState<TriageSnapshot | null>(() => cachedSnapshot);
  const [loadWarning, setLoadWarning] = useState<string | null>(null);
  const [dataSource, setDataSource] = useState<"snapshot" | "demo">("snapshot");

  useEffect(() => {
    setFilters(parsedFilters);
  }, [parsedFilters]);

  useEffect(() => {
    if (cachedSnapshot) {
      setSnapshot(cachedSnapshot);
      setLoadWarning(null);
      setDataSource("snapshot");
      return;
    }

    let cancelled = false;

    async function loadSnapshot() {
      setLoadWarning(null);
      setSnapshot(null);

      try {
        const response = await fetch(withBasePath("/snapshots/triage-open-items.json"));
        if (!response.ok) {
          throw new Error(`Snapshot fetch failed (${response.status})`);
        }

        const payload = normalizeSnapshot((await response.json()) as TriageSnapshot);
        cachedSnapshot = payload;
        if (!cancelled) {
          setSnapshot(payload);
          setDataSource("snapshot");
        }
      } catch (loadError) {
        const message = loadError instanceof Error ? loadError.message : "Snapshot fetch failed";
        if (!cancelled) {
          const demoSnapshot = normalizeSnapshot(buildDemoTriageSnapshot());
          cachedSnapshot = demoSnapshot;
          setSnapshot(demoSnapshot);
          setDataSource("demo");
          setLoadWarning(message);
        }
      }
    }

    void loadSnapshot();

    return () => {
      cancelled = true;
    };
  }, []);

  const filteredItems = useMemo(
    () => (snapshot ? filterTriageItems(snapshot.items, filters) : []),
    [snapshot, filters],
  );
  const filteredSummary = useMemo(() => summarizeTriageItems(filteredItems), [filteredItems]);
  const repoOptions = snapshot?.filterOptions.repos ?? [];
  const labelOptions = snapshot?.filterOptions.labels ?? EMPTY_LABEL_OPTIONS;
  const assigneeOptions = snapshot?.filterOptions.assignees ?? EMPTY_ASSIGNEE_OPTIONS;
  const assigneeGroups = snapshot?.filterOptions.assigneeGroups ?? EMPTY_ASSIGNEE_GROUPS;
  const peopleOptions = snapshot?.filterOptions.people ?? EMPTY_PERSON_OPTIONS;
  const organizationOptions = snapshot?.filterOptions.organizations ?? EMPTY_ORGANIZATION_OPTIONS;
  const focusInsights = useMemo(
    () => buildTriageFocusInsights(filteredItems, assigneeOptions, labelOptions),
    [filteredItems, assigneeOptions, labelOptions],
  );
  const supportsResponsibilityPriority = snapshot ? snapshotSupportsResponsibilityPriority(snapshot) : false;
  const filteredPrs = useMemo(
    () => filteredItems.filter((item): item is TriagePullRequestRecord => item.type === "pr"),
    [filteredItems],
  );
  const filteredIssues = useMemo(
    () => filteredItems.filter((item) => item.type === "issue"),
    [filteredItems],
  );
  const priorityQueue = useMemo(
    () => supportsResponsibilityPriority
      ? sortTriagePullRequestsByPriority(filteredPrs, filters)
      : filteredPrs,
    [filteredPrs, filters, supportsResponsibilityPriority],
  );
  const priorityMap = useMemo(() => {
    const entries = priorityQueue.map((item) => [item.id, buildScopedPriority(item, filters)] as const);
    return new Map(entries);
  }, [priorityQueue, filters]);
  const organizationRows = useMemo(
    () => buildTriageLoadRows(filteredPrs, "organization"),
    [filteredPrs],
  );
  const peopleRows = useMemo(
    () => buildTriageLoadRows(filteredPrs, "person"),
    [filteredPrs],
  );
  const permalink = buildTriageHref("/triage", filters);
  const totalItems = snapshot?.summary.totalItems ?? 0;
  const filteredCountLabel = snapshot
    ? `${filteredItems.length} of ${totalItems} open items`
    : "Loading";
  const scopeSelectionActive = filters.people.length > 0 || filters.organizations.length > 0;

  if (!snapshot) {
    return (
      <div className="dashboard-shell">
        <div className="title-bar">
          <span className="title-bar-name">Zephyr triage board</span>
          <ActivityPageNav currentView="triage" />
        </div>
        <section className="panel">
          <p className="eyebrow">Static snapshot</p>
          <p className="token-copy">Loading triage snapshot…</p>
        </section>
      </div>
    );
  }

  return (
    <div className="dashboard-shell">
      <div className="title-bar">
        <span className="title-bar-name">Zephyr triage board</span>
        <span className="title-bar-timestamp">
          {formatDistanceToNow(new Date(snapshot.collectedAt), { addSuffix: true })}
          {" · "}
          {formatISO9075(new Date(snapshot.collectedAt))}
        </span>
        <ActivityPageNav currentView="triage" />
      </div>

      <section className="panel triage-filter-panel">
        <div className="panel-header compact">
          <div>
            <p className="eyebrow">Current open items</p>
            <h2>PR responsibility triage</h2>
          </div>
          <span className="sync-pill">
            <span className={clsx("sync-dot", dataSource === "demo" ? "demo" : "cache")} />
            {filteredCountLabel}
          </span>
        </div>

        {dataSource === "demo" && (
          <p className="token-copy">
            Showing seeded demo triage data because the live snapshot could not be loaded
            {loadWarning ? ` (${loadWarning})` : ""}.
            {" "}For a file-based local snapshot without hitting GitHub, run <code>npm run seed-triage-demo</code>.
          </p>
        )}

        {!supportsResponsibilityPriority && (
          <p className="token-copy">
            This snapshot does not include responsibility-priority metadata yet. Showing the legacy triage view until a newer triage snapshot is generated.
          </p>
        )}

        <div className="triage-controls">
          <FilterChipGroup
            label="Type"
            value={filters.type}
            onChange={(type) => setFilters((current) => ({ ...current, type }))}
            options={[
              { value: "all", label: "All" },
              { value: "pr", label: "PR" },
              { value: "issue", label: "Issue" },
            ]}
          />
          <FilterChipGroup
            label="Status"
            value={filters.status}
            onChange={(status) => setFilters((current) => ({ ...current, status }))}
            options={[
              { value: "all", label: "All" },
              { value: "open", label: "Open" },
              { value: "draft", label: "Draft" },
            ]}
          />
          <FilterChipGroup
            label="Checks"
            value={filters.checks}
            onChange={(checks) => setFilters((current) => ({ ...current, checks }))}
            options={[
              { value: "all", label: "All" },
              { value: "passed", label: "Passed" },
              { value: "other", label: "Other" },
            ]}
          />
          <FilterChipGroup
            label="Review"
            value={filters.review}
            onChange={(review) => setFilters((current) => ({ ...current, review }))}
            options={[
              { value: "all", label: "All" },
              { value: "changes_requested", label: "Changes requested" },
              { value: "approved", label: "Approved" },
              { value: "commented", label: "Commented" },
              { value: "none", label: "None" },
            ]}
          />

          <label>
            <span>Repository</span>
            <select
              value={filters.repo}
              onChange={(event) => setFilters((current) => ({ ...current, repo: event.target.value }))}
            >
              <option value="all">All repositories</option>
              {repoOptions.map((repo) => (
                <option key={repo} value={repo}>
                  {repo}
                </option>
              ))}
            </select>
          </label>

          <label>
            <span>Keyword</span>
            <input
              className="filter-text-input"
              type="search"
              value={filters.keyword}
              placeholder="Search title, body, labels, people"
              onChange={(event) => setFilters((current) => ({ ...current, keyword: event.target.value }))}
            />
          </label>

          <SearchableAssigneeMultiSelect
            options={assigneeOptions}
            selected={filters.assignees}
            includeUnassigned={filters.includeUnassigned}
            onChange={({ assignees, includeUnassigned }) => setFilters((current) => ({
              ...current,
              assignees,
              includeUnassigned,
            }))}
          />

          <SearchableLabelMultiSelect
            label="Label include"
            options={labelOptions}
            selected={filters.labelInclude}
            emptyLabel="No include labels"
            onChange={(labelInclude) => setFilters((current) => ({ ...current, labelInclude }))}
          />

          <SearchableLabelMultiSelect
            label="Label exclude"
            options={labelOptions}
            selected={filters.labelExclude}
            emptyLabel="No exclude labels"
            onChange={(labelExclude) => setFilters((current) => ({ ...current, labelExclude }))}
          />

          {supportsResponsibilityPriority && (
            <>
              <SearchableOrganizationMultiSelect
                options={organizationOptions}
                selected={filters.organizations}
                onChange={(organizations) => setFilters((current) => ({ ...current, organizations }))}
              />
              <SearchablePeopleMultiSelect
                options={peopleOptions}
                selected={filters.people}
                onChange={(people) => setFilters((current) => ({ ...current, people }))}
              />
            </>
          )}
        </div>

        {assigneeGroups.length > 0 && (
          <div className="filter-field triage-chip-group">
            <span>Assignee groups</span>
            <div className="triage-chip-row">
              {assigneeGroups.map((group) => (
                <button
                  key={group.id}
                  type="button"
                  title={group.description}
                  className={clsx("activity-page-link", isAssigneeGroupActive(filters, group) && "active")}
                  onClick={() => setFilters((current) => (
                    isAssigneeGroupActive(current, group)
                      ? { ...current, assignees: [], includeUnassigned: false }
                      : { ...current, assignees: [...group.assignees], includeUnassigned: group.includeUnassigned }
                  ))}
                >
                  {group.label}
                  <span className="triage-chip-count">{group.count}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {supportsResponsibilityPriority && (
          <div className="filter-field triage-chip-group">
            <span>Scope impact</span>
            <span className="triage-subtle">
              Organization and people scope only reprioritize PR queues and highlight responsibility rows.
            </span>
            {scopeSelectionActive && (
              <div className="triage-chip-row">
                {filters.organizations.map((organization) => (
                  <button
                    key={organization}
                    type="button"
                    className="activity-page-link active"
                    onClick={() => setFilters((current) => ({ ...current, organizations: toggleSelection(current.organizations, organization) }))}
                  >
                    {organization}
                  </button>
                ))}
                {filters.people.map((person) => (
                  <button
                    key={person}
                    type="button"
                    className="activity-page-link active"
                    onClick={() => setFilters((current) => ({ ...current, people: toggleSelection(current.people, person) }))}
                  >
                    @{person}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="filter-actions">
          <button
            type="button"
            className="secondary-button"
            onClick={() => setFilters(DEFAULT_TRIAGE_FILTERS)}
          >
            Reset filters
          </button>
          <a className="ghost-button" href={permalink}>
            Permalink
          </a>
        </div>
      </section>

      <section className="summary-grid">
        <article className="summary-card violet">
          <span>Open items</span>
          <strong>{filteredSummary.totalItems}</strong>
        </article>
        <article className="summary-card emerald">
          <span>Ready PRs</span>
          <strong>{filteredSummary.reviewablePrs}</strong>
        </article>
        <article className="summary-card rose">
          <span>Blocked PRs</span>
          <strong>{filteredSummary.blockedPrs}</strong>
        </article>
        <article className="summary-card blue">
          <span>Open issues</span>
          <strong>{filteredSummary.totalIssues}</strong>
        </article>
      </section>

      {supportsResponsibilityPriority ? (
        <>
          {filters.type !== "issue" && (
            <>
              <section className="triage-focus-grid triage-load-grid">
                <ScopeLoadPanel
                  title="Organization load"
                  eyebrow="Responsibility view"
                  rows={organizationRows}
                  selected={filters.organizations}
                  onToggle={(organization) => setFilters((current) => ({
                    ...current,
                    organizations: toggleSelection(current.organizations, organization),
                  }))}
                />
                <ScopeLoadPanel
                  title="People load"
                  eyebrow="Responsibility view"
                  rows={peopleRows}
                  selected={filters.people}
                  onToggle={(person) => setFilters((current) => ({
                    ...current,
                    people: toggleSelection(current.people, person),
                  }))}
                />
              </section>

              <section className="triage-focus-grid">
                <article className="panel">
                  <div className="panel-header compact">
                    <div>
                      <p className="eyebrow">Priority queue</p>
                      <h2>PR responsibility queue</h2>
                    </div>
                    <span className="triage-subtle">
                      {scopeSelectionActive ? "Base priority + selected scope boost" : "Base priority only"}
                    </span>
                  </div>
                  <PriorityQueueTable
                    items={priorityQueue}
                    labelOptions={labelOptions}
                    priorities={priorityMap}
                  />
                </article>
              </section>
            </>
          )}

          <section className="triage-focus-grid">
            <article className="panel">
              <div className="panel-header compact">
                <div>
                  <p className="eyebrow">Secondary signal</p>
                  <h2>Label concentration</h2>
                </div>
                <span className="triage-subtle">Current filtered slice</span>
              </div>
              <FocusLabelsList items={focusInsights.labels} />
            </article>

            {filters.type !== "pr" && (
              <article className="panel">
                <div className="panel-header compact">
                  <div>
                    <p className="eyebrow">PR-only note</p>
                    <h2>Open issues</h2>
                  </div>
                  <span className="triage-subtle">Priority analysis applies to PRs only</span>
                </div>
                <IssueQueueTable items={filteredIssues} labelOptions={labelOptions} />
              </article>
            )}
          </section>
        </>
      ) : (
        <>
          <section className="triage-focus-grid">
            <article className="panel">
              <div className="panel-header compact">
                <div>
                  <p className="eyebrow">Legacy focus</p>
                  <h2>Assignee concentration</h2>
                </div>
                <span className="triage-subtle">Current filtered slice</span>
              </div>
              <FocusPeopleList items={focusInsights.assignees} />
            </article>
            <article className="panel">
              <div className="panel-header compact">
                <div>
                  <p className="eyebrow">Legacy focus</p>
                  <h2>Label concentration</h2>
                </div>
                <span className="triage-subtle">Current filtered slice</span>
              </div>
              <FocusLabelsList items={focusInsights.labels} />
            </article>
          </section>

          <section className="panel table-panel detail-panel">
            <div className="panel-header compact">
              <div>
                <p className="eyebrow">Updated desc</p>
                <h2>Open triage table</h2>
              </div>
              <span className="triage-subtle">
                {filters.type === "all" ? "PRs and issues" : filters.type === "pr" ? "Pull requests only" : "Issues only"}
              </span>
            </div>
            <LegacyTriageTable items={filteredItems} labelOptions={labelOptions} />
          </section>
        </>
      )}
    </div>
  );
}
