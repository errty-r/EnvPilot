import { useCallback, useEffect, useState } from "react";
import type { AnalysisResult, AnalyzeOptions, EngineClient, RuleInfo } from "@envpilot/engine";

export function useEngine(client: EngineClient, root: string, options?: AnalyzeOptions) {
  const configPath = options?.configPath;
  const project = options?.project;
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [watching, setWatching] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [catalog, setCatalog] = useState<RuleInfo[]>([]);

  // `attempt` is an intentional retry trigger: bumping it re-runs the initialization effect.
  useEffect(() => {
    let cancelled = false;
    const off = client.on("analysis.updated", (payload) => {
      if (cancelled) return;
      setResult(payload as AnalysisResult);
    });
    (async () => {
      try {
        await client.initialize();
        try {
          const rules = await client.rules();
          if (!cancelled) setCatalog(rules);
        } catch {
          // Older engines without rules.list still work; rule help falls back.
        }
        const analyzeOptions: AnalyzeOptions = {
          ...(configPath ? { configPath } : {}),
          ...(project ? { project } : {}),
        };
        const initial = await client.analyze(root, analyzeOptions);
        if (cancelled) return;
        setResult(initial);
        const customScope = Boolean(project || configPath);
        if (!customScope) {
          await client.startWatch(root);
          if (!cancelled) setWatching(true);
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      cancelled = true;
      off();
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [client, root, configPath, project, attempt]);

  const retry = useCallback(() => {
    setError(null);
    setAttempt((value) => value + 1);
  }, []);

  return { result, setResult, error, watching, catalog, retry };
}

export type EngineState = ReturnType<typeof useEngine>;
