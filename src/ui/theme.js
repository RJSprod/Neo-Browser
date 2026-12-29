'use strict';

const luminance = (hex) => [1, 3, 5]
  .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const readableOn = (hex) => (luminance(hex) > 0.18 ? '#000000' : '#ffffff');

/** Paints the app's own screens in Forge's colours. Without a theme, base.css decides. */
function applyTheme(theme) {
  if (!theme) return;
  const text = contrast(theme.text, theme.background) >= 4.5 ? theme.text : readableOn(theme.background);
  const accent = contrast(theme.accent, theme.background) >= 3 ? theme.accent : text;
  const colors = {
    '--bar': theme.background,
    '--surface': theme.field,
    '--field': theme.field,
    '--line': theme.line,
    '--text': text,
    '--quiet': `color-mix(in srgb, ${text} 68%, ${theme.background})`,
    '--ember': accent,
    '--on-ember': readableOn(accent),
  };
  const { style } = document.documentElement;
  style.colorScheme = luminance(theme.background) > 0.18 ? 'light' : 'dark';
  for (const [name, value] of Object.entries(colors)) style.setProperty(name, value);
}
