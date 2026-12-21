function truncateEnd(text: string, maxCols: number): string {
  if (maxCols <= 0) return "";
  if (text.length <= maxCols) return text;
  if (maxCols === 1) return "…";
  return `${text.slice(0, maxCols - 1)}…`;
}

export interface KeymapGridLayout {
  readonly columns: number;
  readonly cellWidth: number;
  readonly keyWidth: number;
  readonly columnGap: number;
}

export function computeKeymapGridLayout(availableCols: number): KeymapGridLayout {
  const safeCols = Math.max(24, Math.floor(availableCols));
  const columnGap = 2;
  const columns = safeCols >= 96 ? 3 : safeCols >= 58 ? 2 : 1;
  const cellWidth = Math.max(20, Math.floor((safeCols - columnGap * (columns - 1)) / columns));
  const keyWidth = Math.min(14, Math.max(8, Math.floor(cellWidth * 0.42)));
  return { columns, cellWidth, keyWidth, columnGap };
}

/**
 * Formats a single cell for the Keymap Cheat-Sheet Active Global Chords grid to an exact
 * fixed width so all columns align cleanly across rows.
 */
export function formatKeymapGridCell(
  row: { readonly key: string; readonly label: string; readonly custom?: boolean },
  layout: Pick<KeymapGridLayout, "cellWidth" | "keyWidth">,
): string {
  const prefix = row.custom ? "* " : "  ";
  const keyCol = truncateEnd(row.key, layout.keyWidth).padEnd(layout.keyWidth);
  const labelBudget = Math.max(4, layout.cellWidth - prefix.length - layout.keyWidth - 1);
  const labelCol = truncateEnd(row.label, labelBudget);
  return `${prefix}${keyCol} ${labelCol}`.padEnd(layout.cellWidth);
}

export function chunkKeymapGridRows<T>(
  items: ReadonlyArray<T>,
  columns: number,
): ReadonlyArray<ReadonlyArray<T>> {
  const safeCols = Math.max(1, Math.floor(columns));
  const rows: Array<ReadonlyArray<T>> = [];
  for (let i = 0; i < items.length; i += safeCols) {
    rows.push(items.slice(i, i + safeCols));
  }
  return rows;
}
