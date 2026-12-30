import type { ThemeColors } from "@envpilot/config";
import type { DoctorCheck, DoctorResult } from "@envpilot/engine";
import { blankLine, pushWrapped, sectionTitle } from "./primitives";
import type { Seg } from "./types";

function styleFor(
  colors: ThemeColors,
  status: DoctorCheck["status"],
): { icon: string; color: string } {
  if (status === "error") return { icon: "✖", color: colors.red };
  if (status === "warning") return { icon: "▲", color: colors.yellow };
  if (status === "info") return { icon: "●", color: colors.cyan };
  return { icon: "✔", color: colors.green };
}

export function buildDoctorDetail(
  result: DoctorResult,
  width: number,
  colors: ThemeColors,
): Seg[][] {
  const out: Seg[][] = [];
  const errors = result.checks.filter((check) => check.status === "error").length;
  const warnings = result.checks.filter((check) => check.status === "warning").length;
  out.push([
    {
      text: result.ok
        ? "Project configuration looks healthy"
        : "Project configuration needs attention",
      color: result.ok ? colors.green : colors.yellow,
    },
  ]);
  out.push([
    {
      text: `${result.checks.length} checks · ${errors} errors · ${warnings} warnings`,
      color: colors.dim,
    },
  ]);
  out.push(blankLine());
  out.push(sectionTitle("Checks", width, colors.border));
  for (const check of result.checks) {
    const style = styleFor(colors, check.status);
    out.push([
      { text: `${style.icon} `, color: style.color },
      { text: check.label, color: colors.text },
    ]);
    pushWrapped(out, check.message, width, colors.dim, "    ");
    if (check.hint) {
      pushWrapped(out, check.hint, width, colors.faint, "    ↳ ");
    }
  }
  out.push(blankLine());
  pushWrapped(
    out,
    "Run `envpilot doctor` from the CLI for scriptable diagnostics.",
    width,
    colors.faint,
  );
  return out;
}
