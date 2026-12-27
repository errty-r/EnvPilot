/** Shared column split for the Filter/Status row and the dashboard grid. */
export const LEFT_COLUMN_RATIO = 0.51;

export function columnWidths(width: number): { leftW: number; rightW: number } {
  const leftW = Math.max(20, Math.floor(width * LEFT_COLUMN_RATIO));
  return { leftW, rightW: Math.max(16, width - leftW) };
}
