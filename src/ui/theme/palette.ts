import {
  RGBA,
  SyntaxStyle,
  type CliRenderer,
  type ColorInput,
  type StyleDefinitionInput,
} from "@opentui/core";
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

export interface CustomEnvironmentTheme {
  readonly id: string;
  readonly name: string;
  readonly appearance: ThemeAppearance;
  readonly colors?: Readonly<Record<string, string>>;
  readonly variants?: {
    readonly light?: Readonly<Record<string, string>>;
    readonly dark?: Readonly<Record<string, string>>;
  };
}

export function mapCustomEnvironmentThemes(
  environmentThemes: ReadonlyArray<CustomEnvironmentTheme> | null | undefined,
): ThemeDefinition[] {
  return (environmentThemes ?? [])
    .filter((et) => et.colors !== undefined)
    .map((et) => ({
      id: et.id,
      label: et.name,
      appearance: et.appearance,
      colors: et.colors as ThemeDefinition["colors"],
      variants: et.variants as ThemeDefinition["variants"],
    }));
}

export interface ResolveThemeOptions {
  readonly transparentBackground?: boolean;
  readonly ansiColors?: boolean;
}

export interface ResolvedTuiTheme {
  readonly id: string;
  readonly label: string;
  readonly appearance: ThemeAppearance;
  readonly transparentBackground: boolean;
  readonly ansiColors: boolean;
  readonly colors: Readonly<Record<ThemeColorRole, ColorInput>>;
  readonly semantic: {
    readonly success: ColorInput;
    readonly info: ColorInput;
    readonly indigo: ColorInput;
    readonly guest: ColorInput;
    readonly diffAddBg: ColorInput;
    readonly diffAddFg: ColorInput;
    readonly diffRemoveBg: ColorInput;
    readonly diffRemoveFg: ColorInput;
    readonly selectionBg: ColorInput;
    readonly selectionFg: ColorInput;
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

/**
 * Maps T3 Code color roles directly onto ANSI-16 indexed terminal colors
 * (`RGBA.fromIndex(0..15)` + default fg/bg) so the TUI inherits the user's
 * terminal emulator palette natively.
 */
function buildAnsi16Theme(
  appearance: ThemeAppearance,
  transparentBackground: boolean,
): ResolvedTuiTheme {
  const isDark = appearance === "dark";
  const fg = RGBA.defaultForeground();
  const bg: ColorInput = transparentBackground ? "transparent" : RGBA.defaultBackground();
  const black = RGBA.fromIndex(0);
  const red = RGBA.fromIndex(1);
  const green = RGBA.fromIndex(2);
  const yellow = RGBA.fromIndex(3);
  const blue = RGBA.fromIndex(4);
  const magenta = RGBA.fromIndex(5);
  const cyan = RGBA.fromIndex(6);
  const white = RGBA.fromIndex(7);
  const brightBlack = RGBA.fromIndex(8);
  const brightRed = RGBA.fromIndex(9);
  const brightGreen = RGBA.fromIndex(10);
  const brightYellow = RGBA.fromIndex(11);
  const brightBlue = RGBA.fromIndex(12);
  const brightMagenta = RGBA.fromIndex(13);
  const brightCyan = RGBA.fromIndex(14);
  const brightWhite = RGBA.fromIndex(15);

  const subtleSurface: ColorInput = transparentBackground ? "transparent" : isDark ? black : white;
  const raisedSurface: ColorInput = isDark ? black : white;
  const mutedFg = brightBlack;
  const accent = isDark ? brightBlue : blue;
  const accentFg = isDark ? black : brightWhite;

  const colors = {} as Record<ThemeColorRole, ColorInput>;
  for (const role of THEME_COLOR_ROLES) {
    colors[role] = fg;
  }

  colors.canvas = bg;
  colors.surface = subtleSurface;
  colors.surfaceRaised = raisedSurface;
  colors.surfaceOverlay = raisedSurface;
  colors.chrome = subtleSurface;
  colors.toolbar = subtleSurface;
  colors.toolbarForeground = fg;
  colors.toolbarBorder = brightBlack;
  colors.sidebar = bg;
  colors.sidebarForeground = fg;
  colors.sidebarMutedForeground = mutedFg;
  colors.sidebarBorder = brightBlack;
  colors.sidebarControlSurface = raisedSurface;
  colors.sidebarRowHover = raisedSurface;
  colors.sidebarRowActive = isDark ? black : white;
  colors.sidebarRowSelected = isDark ? black : white;
  colors.text = fg;
  colors.textMuted = mutedFg;
  colors.placeholder = mutedFg;
  colors.border = brightBlack;
  colors.accent = accent;
  colors.accentSurface = isDark ? blue : cyan;
  colors.accentSurfaceForeground = accentFg;
  colors.warning = isDark ? brightYellow : yellow;
  colors.warningSurface = raisedSurface;
  colors.error = isDark ? brightRed : red;
  colors.errorSurface = raisedSurface;
  colors.messageSurface = raisedSurface;
  colors.messageForeground = fg;
  colors.codeBackground = raisedSurface;
  colors.terminalBackground = bg;
  colors.terminalForeground = fg;

  return {
    id: "ansi-16",
    label: "ANSI-16 (Terminal Palette)",
    appearance,
    transparentBackground,
    ansiColors: true,
    colors,
    semantic: {
      success: isDark ? brightGreen : green,
      info: isDark ? brightCyan : cyan,
      indigo: isDark ? brightMagenta : magenta,
      guest: isDark ? brightMagenta : magenta,
      diffAddBg: raisedSurface,
      diffAddFg: isDark ? brightGreen : green,
      diffRemoveBg: raisedSurface,
      diffRemoveFg: isDark ? brightRed : red,
      selectionBg: isDark ? blue : cyan,
      selectionFg: accentFg,
    },
  };
}

export function resolveTuiTheme(
  themeId: string,
  appearance: ThemeAppearance,
  customThemes: ReadonlyArray<ThemeDefinition> = [],
  options: ResolveThemeOptions = {},
): ResolvedTuiTheme {
  const transparentBackground = Boolean(options.transparentBackground);
  const ansiColors = Boolean(options.ansiColors);

  if (ansiColors) {
    return buildAnsi16Theme(appearance, transparentBackground);
  }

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

  const colors = {} as Record<ThemeColorRole, ColorInput>;
  for (const role of THEME_COLOR_ROLES) {
    const fallbackHex = cssColorToHex(
      fallbackPalette[role],
      appearance === "dark" ? "#18181b" : "#fcfcfc",
    );
    colors[role] = cssColorToHex(rawColors[role] ?? fallbackPalette[role], fallbackHex);
  }

  if (transparentBackground) {
    colors.canvas = "transparent";
    colors.sidebar = "transparent";
    colors.chrome = "transparent";
    colors.toolbar = "transparent";
    colors.surface = "transparent";
    colors.terminalBackground = "transparent";
  }

  const isDark = appearance === "dark";
  return {
    id: effectiveId,
    label,
    appearance,
    transparentBackground,
    ansiColors: false,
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
  const pickColor = (
    ansiDark: number,
    ansiLight: number,
    hexDark: string,
    hexLight: string,
  ): ColorInput =>
    theme.ansiColors
      ? RGBA.fromIndex(isDark ? ansiDark : ansiLight)
      : isDark
        ? hexDark
        : hexLight;
  const kwColor = pickColor(13, 5, "#c084fc", "#7c3aed");
  const strColor = pickColor(10, 2, "#86efac", "#15803d");
  const numColor = pickColor(11, 3, "#fbbf24", "#b45309");
  const fnColor = pickColor(12, 4, "#60a5fa", "#1d4ed8");
  const typeColor = pickColor(14, 6, "#2dd4bf", "#0f766e");
  const propColor = pickColor(12, 4, "#93c5fd", "#1e40af");
  const rawColor = pickColor(13, 5, "#f472b6", "#be185d");

  const styles: Record<string, StyleDefinitionInput> = {
    default: { fg: theme.colors.text },
    text: { fg: theme.colors.text },
    comment: { fg: theme.colors.textMuted, italic: true },
    keyword: { fg: kwColor, bold: true },
    "keyword.control": { fg: kwColor, bold: true },
    string: { fg: strColor },
    number: { fg: numColor },
    boolean: { fg: numColor, bold: true },
    function: { fg: fnColor },
    "function.method": { fg: fnColor },
    type: { fg: typeColor },
    property: { fg: propColor },
    variable: { fg: theme.colors.text },
    operator: { fg: theme.colors.textMuted },
    punctuation: { fg: theme.colors.textMuted },
    // Markdown scopes
    "markup.heading": { fg: theme.colors.accent, bold: true },
    "markup.heading.1": { fg: theme.colors.accent, bold: true, underline: true },
    "markup.heading.2": { fg: theme.colors.accent, bold: true },
    "markup.heading.3": { fg: theme.colors.text, bold: true },
    "markup.heading.4": { fg: theme.colors.text, bold: true },
    "markup.heading.5": { fg: theme.colors.textMuted, bold: true },
    "markup.heading.6": { fg: theme.colors.textMuted, bold: true },
    "markup.strong": { fg: theme.colors.text, bold: true },
    "markup.italic": { fg: theme.colors.text, italic: true },
    "markup.strikethrough": { fg: theme.colors.textMuted, strikethrough: true },
    "markup.raw": { fg: rawColor, bg: theme.colors.codeBackground },
    "markup.raw.inline": { fg: rawColor, bg: theme.colors.codeBackground },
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
