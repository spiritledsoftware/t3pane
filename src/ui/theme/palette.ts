import { SyntaxStyle, type CliRenderer, type StyleDefinitionInput } from "@opentui/core";
import {
  BUILT_IN_THEMES,
  T3_CODE_DARK_THEME_COLORS,
  T3_CODE_LIGHT_THEME_COLORS,
  THEME_COLOR_ROLES,
  type ThemeAppearance,
  type ThemeColorRole,
  type ThemeColors,
  type ThemeDefinition,
} from "@t3tools/shared/themePalettes";
import { formatHex, parse } from "culori";

export interface ResolvedTuiTheme {
  readonly id: string;
  readonly label: string;
  readonly appearance: ThemeAppearance;
  readonly colors: Readonly<Record<ThemeColorRole, string>>;
  readonly semantic: {
    readonly success: string;
    readonly info: string;
    readonly indigo: string;
    readonly guest: string;
    readonly diffAddBg: string;
    readonly diffAddFg: string;
    readonly diffRemoveBg: string;
    readonly diffRemoveFg: string;
    readonly selectionBg: string;
    readonly selectionFg: string;
  };
}

export function cssColorToHex(color: string, fallback: string): string {
  const trimmed = color.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [, r, g, b] = trimmed.split("");
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  try {
    const parsed = parse(trimmed);
    if (parsed) {
      const hex = formatHex(parsed);
      if (hex) return hex.toLowerCase();
    }
  } catch {}
  return fallback;
}

export function listAvailableThemes(
  customThemes: ReadonlyArray<ThemeDefinition> = [],
): ReadonlyArray<{ readonly id: string; readonly label: string; readonly appearance?: ThemeAppearance }> {
  const result: Array<{ readonly id: string; readonly label: string; readonly appearance?: ThemeAppearance }> = [
    { id: "t3-code", label: "T3 Code" },
    ...BUILT_IN_THEMES.map((t) => ({ id: t.id, label: t.label })),
  ];
  for (const custom of customThemes) {
    if (!result.some((r) => r.id === custom.id)) {
      result.push({ id: custom.id, label: custom.label, appearance: custom.appearance });
    }
  }
  return result;
}

export function resolveTuiTheme(
  themeId: string,
  appearance: ThemeAppearance,
  customThemes: ReadonlyArray<ThemeDefinition> = [],
): ResolvedTuiTheme {
  const fallbackPalette =
    appearance === "dark" ? T3_CODE_DARK_THEME_COLORS : T3_CODE_LIGHT_THEME_COLORS;

  let rawColors: ThemeColors = fallbackPalette;
  let label = "T3 Code";
  let effectiveId = "t3-code";

  if (themeId !== "t3-code" && themeId !== "default") {
    const found =
      BUILT_IN_THEMES.find((t) => t.id === themeId) ??
      customThemes.find((t) => t.id === themeId);
    if (found) {
      effectiveId = found.id;
      label = found.label;
      rawColors = found.variants?.[appearance] ?? found.colors;
    }
  }

  const colors = {} as Record<ThemeColorRole, string>;
  for (const role of THEME_COLOR_ROLES) {
    const fallbackHex = cssColorToHex(
      fallbackPalette[role],
      appearance === "dark" ? "#18181b" : "#fcfcfc",
    );
    colors[role] = cssColorToHex(rawColors[role] ?? fallbackPalette[role], fallbackHex);
  }

  const isDark = appearance === "dark";
  return {
    id: effectiveId,
    label,
    appearance,
    colors,
    semantic: {
      success: isDark ? "#4ade80" : "#16a34a",
      info: isDark ? "#60a5fa" : "#2563eb",
      indigo: isDark ? "#818cf8" : "#4f46e5",
      guest: isDark ? "#c084fc" : "#9333ea",
      diffAddBg: isDark ? "#132a1d" : "#dcfce7",
      diffAddFg: isDark ? "#86efac" : "#166534",
      diffRemoveBg: isDark ? "#2d1418" : "#fee2e2",
      diffRemoveFg: isDark ? "#fca5a5" : "#991b1b",
      selectionBg: colors.accentSurface,
      selectionFg: colors.accentSurfaceForeground,
    },
  };
}

/**
 * Create a per-renderer SyntaxStyle for OpenTUI `<markdown>`, `<code>`, and `<diff>`.
 * Always owned by `renderer.nativeScene` so concurrent renderers never share native handles.
 */
export function buildSyntaxStyleForRenderer(
  renderer: CliRenderer,
  theme: ResolvedTuiTheme,
): SyntaxStyle {
  const isDark = theme.appearance === "dark";
  const styles: Record<string, StyleDefinitionInput> = {
    default: { fg: theme.colors.text },
    text: { fg: theme.colors.text },
    comment: { fg: theme.colors.textMuted, italic: true },
    keyword: { fg: isDark ? "#c084fc" : "#7c3aed", bold: true },
    "keyword.control": { fg: isDark ? "#c084fc" : "#7c3aed", bold: true },
    string: { fg: isDark ? "#86efac" : "#15803d" },
    number: { fg: isDark ? "#fbbf24" : "#b45309" },
    boolean: { fg: isDark ? "#fbbf24" : "#b45309", bold: true },
    function: { fg: isDark ? "#60a5fa" : "#1d4ed8" },
    "function.method": { fg: isDark ? "#60a5fa" : "#1d4ed8" },
    type: { fg: isDark ? "#2dd4bf" : "#0f766e" },
    property: { fg: isDark ? "#93c5fd" : "#1e40af" },
    variable: { fg: theme.colors.text },
    operator: { fg: theme.colors.textMuted },
    punctuation: { fg: theme.colors.textMuted },
    // Markdown scopes
    "markup.heading": { fg: theme.colors.accent, bold: true },
    "markup.heading.1": { fg: theme.colors.accent, bold: true, underline: true },
    "markup.heading.2": { fg: theme.colors.accent, bold: true },
    "markup.heading.3": { fg: theme.colors.text, bold: true },
    "markup.strong": { fg: theme.colors.text, bold: true },
    "markup.italic": { fg: theme.colors.text, italic: true },
    "markup.strikethrough": { fg: theme.colors.textMuted, strikethrough: true },
    "markup.raw": { fg: isDark ? "#f472b6" : "#be185d", bg: theme.colors.codeBackground },
    "markup.raw.inline": { fg: isDark ? "#f472b6" : "#be185d", bg: theme.colors.codeBackground },
    "markup.link": { fg: theme.semantic.info, underline: true },
    "markup.link.url": { fg: theme.colors.textMuted, underline: true },
    "markup.list": { fg: theme.colors.accent },
    "markup.quote": { fg: theme.colors.textMuted, italic: true },
    conceal: { fg: theme.colors.border },
    // Diff scopes
    "diff.plus": { fg: theme.semantic.diffAddFg, bg: theme.semantic.diffAddBg },
    "diff.minus": { fg: theme.semantic.diffRemoveFg, bg: theme.semantic.diffRemoveBg },
    "diff.delta": { fg: theme.semantic.info },
  };
  return SyntaxStyle.fromStyles(styles, renderer.nativeScene);
}
