import type { AnalysisResult } from "@envpilot/engine";

export function formatSarif(result: AnalysisResult): string {
  const ruleIds = [...new Set(result.findings.map((f) => f.rule))].toSorted();
  const sarif = {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "EnvPilot",
            version: result.engineVersion,
            informationUri: "https://github.com/envpilot/envpilot",
            rules: ruleIds.map((id) => ({ id })),
          },
        },
        results: result.findings.map((f) => {
          const level =
            f.severity === "error" ? "error" : f.severity === "warning" ? "warning" : "note";
          const finding: Record<string, unknown> = {
            ruleId: f.rule,
            level,
            message: { text: f.hint ? `${f.message} — ${f.hint}` : f.message },
          };
          if (f.file) {
            finding.locations = [
              {
                physicalLocation: {
                  artifactLocation: { uri: f.file },
                  region: {
                    startLine: f.line ?? 1,
                    startColumn: f.column ?? 1,
                  },
                },
              },
            ];
          }
          if (f.variable) {
            finding.partialFingerprints = { "envpilot/variable": `${f.rule}:${f.variable}` };
          }
          return finding;
        }),
      },
    ],
  };
  return JSON.stringify(sarif, null, 2);
}
