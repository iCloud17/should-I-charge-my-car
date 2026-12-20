// theme.js - resolve and apply the color theme; "auto" follows local time.
// index.html, 404.html and the guides pages inline a copy of the night rule to
// set the theme before first paint. Keep the hours in sync.

export const THEME_MODES = ["auto", "light", "dark"];

const NIGHT_START_HOUR = 19;
const NIGHT_END_HOUR = 7;

export function isNight(date = new Date()) {
  const h = date.getHours();
  return h >= NIGHT_START_HOUR || h < NIGHT_END_HOUR;
}

export function resolveTheme(mode, date = new Date()) {
  if (mode === "light" || mode === "dark") return mode;
  return isNight(date) ? "dark" : "light";
}

export function applyTheme(mode, date = new Date()) {
  const theme = resolveTheme(mode, date);
  document.documentElement.dataset.theme = theme;
  return theme;
}

export function nextThemeMode(mode) {
  const i = THEME_MODES.indexOf(mode);
  return THEME_MODES[(i + 1) % THEME_MODES.length];
}

export function themeLabel(mode) {
  switch (mode) {
    case "light":
      return { icon: "\u2600\uFE0F", text: "Light" }; // sun
    case "dark":
      return { icon: "\u{1F319}", text: "Dark" }; // crescent moon
    default:
      return { icon: "\u{1F317}", text: "Auto" }; // half moon
  }
}
