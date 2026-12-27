import type { RuleInfo } from "@envpilot/engine";
import { titleFromId } from "./views";

export function ruleInfoFor(catalog: RuleInfo[], id: string): RuleInfo {
  return (
    catalog.find((rule) => rule.id === id) ?? {
      id,
      title: titleFromId(id),
      description: "No documentation is available for this rule in the current engine version.",
      category: "other",
      defaultSeverity: "warning",
      hint: "Update envpilot-engine to get rule documentation.",
    }
  );
}
