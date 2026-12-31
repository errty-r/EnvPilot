import { useRenderer, useTerminalDimensions } from "@opentui/react";
import {
  BulkFixPanel,
  DetailsPanel,
  FooterBar,
  HelpPanel,
  OverviewPanel,
  PalettePanel,
  EngineErrorScreen,
  LoadingScreen,
  SettingsPanel,
  TooSmallScreen,
  TopChrome,
  type KeyHint,
} from "../components";
import { footerHints, topNoticeFor } from "./chrome";
import { MIN_HEIGHT, MIN_WIDTH, type AppProps } from "./types";
import { useAppActions } from "../hooks/use-actions";
import { useAppearance } from "../hooks/use-appearance";
import { useDashboard } from "../hooks/use-dashboard";
import { useEngine } from "../hooks/use-engine";
import { useAppKeyboard } from "../hooks/use-keyboard";
import { useNotice } from "../hooks/use-notice";

export function App({ root, options, client, initialUi, configPath, warnings, onQuit }: AppProps) {
  const renderer = useRenderer();
  const { width, height } = useTerminalDimensions();

  const engine = useEngine(client, root, options);
  const appearance = useAppearance(initialUi, renderer);
  const notice = useNotice(warnings);
  const dashboard = useDashboard({
    result: engine.result,
    catalog: engine.catalog,
    clearNotice: notice.clearNotice,
    setInfo: notice.setInfo,
  });
  const actions = useAppActions({
    root,
    options,
    client,
    renderer,
    width,
    result: engine.result,
    setResult: engine.setResult,
    catalog: engine.catalog,
    dashboard,
    appearance,
    notice,
    onQuit,
  });
  useAppKeyboard({ configPath, engine, dashboard, appearance, notice, actions, onQuit });

  const C = appearance.colors;
  const { fill } = appearance;
  const borderMode = appearance.borderMode;

  if (width < MIN_WIDTH || height < MIN_HEIGHT) {
    return (
      <TooSmallScreen
        colors={C}
        fill={fill}
        width={width}
        height={height}
        minWidth={MIN_WIDTH}
        minHeight={MIN_HEIGHT}
      />
    );
  }
  if (engine.error && !engine.result) {
    return (
      <EngineErrorScreen
        colors={C}
        fill={fill}
        width={width}
        height={height}
        error={engine.error}
      />
    );
  }
  if (!engine.result) {
    return <LoadingScreen colors={C} fill={fill} width={width} height={height} root={root} />;
  }

  const result = engine.result;
  const { overlay, paletteCommands, fixLines, generateLines, syncLines } = actions;
  const mainHeight = Math.max(1, height - 4);
  const hints: KeyHint[] = footerHints(overlay, dashboard.searchOpen);
  const status =
    overlay || dashboard.searchOpen
      ? ""
      : `${appearance.resolvedTheme.name} · ${appearance.border} · bg ${appearance.background ? "on" : "off"}`;
  const overlayNotice = topNoticeFor(overlay, notice.notice);
  const totalCoverage = dashboard.overview?.coverage.length ?? 0;
  const sortLabel =
    dashboard.activePane === "coverage"
      ? "—"
      : (dashboard.sorts[dashboard.activePane] ?? "severity");
  const visibleCount = dashboard.activePane === "coverage" ? totalCoverage : dashboard.paneLength;

  return (
    <box flexDirection="column" width={width} height={height} backgroundColor={fill(C.bg)}>
      <TopChrome
        colors={C}
        fill={fill}
        border={borderMode}
        width={width}
        root={root}
        searchOpen={dashboard.searchOpen}
        searchDraft={dashboard.searchDraft}
        effectiveSearch={dashboard.effectiveSearch}
        kindFilter={dashboard.filter}
        fileFilter={dashboard.fileFilter}
        ruleFilter={dashboard.ruleFilter}
        sortLabel={sortLabel}
        visibleCount={visibleCount}
        searchCounts={dashboard.searchCounts}
        notice={overlayNotice}
        watching={engine.watching}
        summary={result.summary}
      />

      {overlay?.kind === "bulk" ? (
        <box flexDirection="row" height={mainHeight} backgroundColor={fill(C.bg)}>
          <BulkFixPanel
            colors={C}
            fill={fill}
            border={borderMode}
            height={mainHeight}
            titles={overlay.titles}
            busy={overlay.busy}
            error={overlay.error}
          />
        </box>
      ) : overlay?.kind === "help" ? (
        <box flexDirection="row" height={mainHeight} backgroundColor={fill(C.bg)}>
          <HelpPanel
            colors={C}
            fill={fill}
            border={borderMode}
            height={mainHeight}
            configPath={configPath}
          />
        </box>
      ) : overlay?.kind === "palette" ? (
        <box flexDirection="row" height={mainHeight} backgroundColor={fill(C.bg)}>
          <PalettePanel
            colors={C}
            fill={fill}
            border={borderMode}
            height={mainHeight}
            width={width}
            query={overlay.query}
            items={paletteCommands.map(({ id, label, keys }) => ({ id, label, keys }))}
            index={overlay.index}
          />
        </box>
      ) : overlay?.kind === "settings" ? (
        <box flexDirection="row" height={mainHeight} backgroundColor={fill(C.bg)}>
          <SettingsPanel
            colors={C}
            fill={fill}
            border={borderMode}
            height={mainHeight}
            row={overlay.row}
            themeName={appearance.resolvedTheme.name}
            themeId={appearance.themeId}
            borderValue={appearance.border}
            background={appearance.background}
            configPath={configPath}
          />
        </box>
      ) : overlay?.kind === "generate" ? (
        <box flexDirection="row" height={mainHeight} backgroundColor={fill(C.bg)}>
          <DetailsPanel
            colors={C}
            fill={fill}
            border={borderMode}
            height={mainHeight}
            title={
              overlay.targets.length === 1
                ? `Generate · ${overlay.targets[0]!.target}`
                : `Generate · ${overlay.targets.length} files`
            }
            lines={generateLines ?? []}
          />
        </box>
      ) : overlay?.kind === "sync" ? (
        <box flexDirection="row" height={mainHeight} backgroundColor={fill(C.bg)}>
          <DetailsPanel
            colors={C}
            fill={fill}
            border={borderMode}
            height={mainHeight}
            title={`Sync · ${overlay.target}`}
            lines={syncLines ?? []}
          />
        </box>
      ) : overlay?.kind === "details" ? (
        <box flexDirection="row" height={mainHeight} backgroundColor={fill(C.bg)}>
          <DetailsPanel
            colors={C}
            fill={fill}
            border={borderMode}
            height={mainHeight}
            title={overlay.title}
            lines={overlay.lines}
          />
        </box>
      ) : overlay?.kind === "fix" ? (
        <box flexDirection="row" height={mainHeight} backgroundColor={fill(C.bg)}>
          <DetailsPanel
            colors={C}
            fill={fill}
            border={borderMode}
            height={mainHeight}
            title="Confirm fix"
            lines={fixLines ?? []}
          />
        </box>
      ) : dashboard.overview ? (
        <box flexDirection="row" height={mainHeight} backgroundColor={fill(C.bg)}>
          <OverviewPanel
            colors={C}
            fill={fill}
            border={borderMode}
            height={mainHeight}
            width={width}
            model={dashboard.overview}
            active={dashboard.activePane}
            selected={dashboard.selected}
          />
        </box>
      ) : null}

      <FooterBar
        colors={C}
        fill={fill}
        width={width}
        brand={`◆ EnvPilot v${result.engineVersion}`}
        hints={hints}
        status={status}
      />
    </box>
  );
}
