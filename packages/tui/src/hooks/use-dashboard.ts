import { useEffect, useMemo, useState } from "react";
import {
  formatValueType,
  type AnalysisResult,
  type Finding,
  type RuleInfo,
  type VariableReport,
} from "@envpilot/engine";
import { FILTERS, INITIAL_SORTS, type Filter, type SortState } from "../app/types";
import {
  PANES,
  buildFileItems,
  buildOverview,
  buildRuleItems,
  filterFindings,
  matchesQuery,
  nextSortMode,
  sortFileItems,
  sortFindings,
  sortRuleItems,
  sortVariables,
  type Pane,
} from "../lib/views";

export interface DashboardOptions {
  result: AnalysisResult | null;
  catalog: RuleInfo[];
  clearNotice: () => void;
  setInfo: (text: string) => void;
}

export function useDashboard({ result, catalog, clearNotice, setInfo }: DashboardOptions) {
  const [activePane, setActivePane] = useState<Pane>("variables");
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [searchDraft, setSearchDraft] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [fileFilter, setFileFilter] = useState<string | null>(null);
  const [ruleFilter, setRuleFilter] = useState<string | null>(null);
  const [sorts, setSorts] = useState<SortState>(INITIAL_SORTS);
  const [selected, setSelected] = useState(0);
  const [selectedFixes, setSelectedFixes] = useState<Set<string>>(new Set());

  const findings = useMemo<Finding[]>(() => result?.findings ?? [], [result]);
  const variablesAll = useMemo<VariableReport[]>(() => result?.variables ?? [], [result]);
  const effectiveSearch = searchOpen ? searchDraft : search;

  const searchMatchedFindings = useMemo(
    () =>
      filterFindings(findings, {
        severity: "all",
        search: effectiveSearch,
        file: null,
        rule: null,
      }),
    [findings, effectiveSearch],
  );
  const searchResult = useMemo(
    () => (result ? { ...result, findings: searchMatchedFindings } : null),
    [result, searchMatchedFindings],
  );

  const searchCounts = useMemo(() => {
    if (!searchResult) return { findings: 0, files: 0, variables: 0, rules: 0 };
    const query = effectiveSearch.trim();
    return {
      findings: searchMatchedFindings.length,
      files: buildFileItems(searchResult).filter(
        (item) => !query || item.total > 0 || matchesQuery([item.path, item.kind], query),
      ).length,
      variables: variablesAll.filter((variable) =>
        matchesQuery(
          [
            variable.name,
            variable.project,
            formatValueType(variable.valueType),
            variable.typeSource,
          ],
          effectiveSearch,
        ),
      ).length,
      rules: buildRuleItems(searchResult, catalog).filter(
        (item) =>
          !query || item.count > 0 || matchesQuery([item.id, item.title, item.category], query),
      ).length,
    };
  }, [searchResult, searchMatchedFindings, variablesAll, catalog, effectiveSearch]);

  const shownFindings = useMemo(
    () =>
      sortFindings(
        filterFindings(findings, {
          severity: filter,
          search: effectiveSearch,
          file: fileFilter,
          rule: ruleFilter,
        }),
        sorts.findings,
      ),
    [findings, filter, effectiveSearch, fileFilter, ruleFilter, sorts.findings],
  );
  const shownVariables = useMemo(
    () => sortVariables(variablesAll, findings, effectiveSearch, sorts.variables),
    [variablesAll, findings, effectiveSearch, sorts.variables],
  );
  const fileItems = useMemo(() => {
    if (!searchResult) return [];
    const query = effectiveSearch.trim();
    const all = buildFileItems(searchResult).filter(
      (item) => !query || item.total > 0 || matchesQuery([item.path, item.kind], query),
    );
    return sortFileItems(all, sorts.files);
  }, [searchResult, effectiveSearch, sorts.files]);
  const ruleItems = useMemo(() => {
    if (!searchResult) return [];
    const query = effectiveSearch.trim();
    const all = buildRuleItems(searchResult, catalog).filter(
      (item) =>
        !query || item.count > 0 || matchesQuery([item.id, item.title, item.category], query),
    );
    return sortRuleItems(all, sorts.rules);
  }, [searchResult, catalog, effectiveSearch, sorts.rules]);
  const overview = useMemo(
    () =>
      result
        ? buildOverview(result, catalog, effectiveSearch, {
            severity: filter,
            file: fileFilter,
            rule: ruleFilter,
            sorts,
          })
        : null,
    [result, catalog, effectiveSearch, filter, fileFilter, ruleFilter, sorts],
  );

  const paneLength =
    activePane === "findings"
      ? shownFindings.length
      : activePane === "variables"
        ? shownVariables.length
        : activePane === "files"
          ? fileItems.length
          : activePane === "rules"
            ? ruleItems.length
            : 0;

  useEffect(() => {
    // Keep the cursor in range when search/filter changes shrink the focused pane.
    // oxlint-disable-next-line react/set-state-in-effect
    setSelected((value) => Math.min(value, Math.max(0, paneLength - 1)));
  }, [paneLength]);

  useEffect(() => {
    if (!result) return;
    // oxlint-disable-next-line react/set-state-in-effect
    setSelectedFixes((previous) => {
      const valid = new Set(result.fixes.map((fix) => fix.id));
      const next = new Set([...previous].filter((id) => valid.has(id)));
      return next.size === previous.size ? previous : next;
    });
  }, [result]);

  const currentFinding = activePane === "findings" ? shownFindings[selected] : undefined;
  const currentVariable = activePane === "variables" ? shownVariables[selected] : undefined;
  const currentFile = activePane === "files" ? fileItems[selected] : undefined;
  const currentRule = activePane === "rules" ? ruleItems[selected] : undefined;

  const switchPane = (next: Pane) => {
    setActivePane(next);
    setSelected(0);
    clearNotice();
  };

  const cyclePane = (delta: number) => {
    const index = PANES.indexOf(activePane);
    const next = PANES[(index + delta + PANES.length) % PANES.length] ?? "findings";
    switchPane(next);
  };

  const cycleFilters = () => {
    const next = FILTERS[(FILTERS.indexOf(filter) + 1) % FILTERS.length] ?? "all";
    setFilter(next);
    setSelected(0);
    clearNotice();
  };

  const clearFilters = () => {
    const hadFilters =
      filter !== "all" || fileFilter !== null || ruleFilter !== null || search.length > 0;
    setFilter("all");
    setFileFilter(null);
    setRuleFilter(null);
    setSearch("");
    setSearchDraft("");
    setSelected(0);
    if (hadFilters) setInfo("Filters cleared");
  };

  const cycleSort = () => {
    if (activePane === "coverage") return;
    const next = nextSortMode(activePane, sorts[activePane]);
    setSorts((previous) => ({ ...previous, [activePane]: next }));
    setSelected(0);
    setInfo(`Sort: ${next}`);
  };

  return {
    activePane,
    setActivePane,
    filter,
    setFilter,
    search,
    setSearch,
    searchDraft,
    setSearchDraft,
    searchOpen,
    setSearchOpen,
    fileFilter,
    setFileFilter,
    ruleFilter,
    setRuleFilter,
    sorts,
    setSorts,
    selected,
    setSelected,
    selectedFixes,
    setSelectedFixes,
    findings,
    variablesAll,
    effectiveSearch,
    searchCounts,
    shownFindings,
    shownVariables,
    fileItems,
    ruleItems,
    overview,
    paneLength,
    currentFinding,
    currentVariable,
    currentFile,
    currentRule,
    switchPane,
    cyclePane,
    cycleFilters,
    clearFilters,
    cycleSort,
  };
}

export type DashboardState = ReturnType<typeof useDashboard>;
