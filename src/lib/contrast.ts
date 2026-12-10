/**
 * contrast.ts — utilitários puros de cor para o design system.
 *
 * Servem para testar (e revisar) os tokens de `src/index.css`: os testes leem
 * o CSS de verdade e conferem os contrastes WCAG dos pares usados na UI.
 * Nada aqui depende do DOM.
 */

export interface Hsl {
  h: number;
  s: number;
  l: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Converte "222.2 84% 4.9%" em { h, s, l }. Retorna null se não for um triplet HSL. */
export const parseHslTriplet = (value: string): Hsl | null => {
  const match = value
    .trim()
    .match(/^(-?\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)%\s+(\d+(?:\.\d+)?)%$/);
  if (!match) return null;
  return {
    h: Number(match[1]),
    s: Number(match[2]),
    l: Number(match[3]),
  };
};

/** Extrai as variáveis HSL de um bloco de seletor do CSS (ex.: ":root"). */
export const parseCssHslVars = (css: string, selector = ':root'): Record<string, Hsl> => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const block = css.match(new RegExp(`${escaped}[^{]*\\{([\\s\\S]*?)\\}`, 'm'));
  if (!block) return {};

  const vars: Record<string, Hsl> = {};
  const re = /--([a-z0-9-]+)\s*:\s*([^;]+);/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(block[1])) !== null) {
    const hsl = parseHslTriplet(match[2]);
    if (hsl) vars[match[1]] = hsl;
  }
  return vars;
};

/** HSL (0–360, 0–100, 0–100) para RGB normalizado (0–1). */
export const hslToRgb = ({ h, s, l }: Hsl): [number, number, number] => {
  const saturation = clamp(s, 0, 100) / 100;
  const lightness = clamp(l, 0, 100) / 100;
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const hue = ((h % 360) + 360) % 360;
  const x = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lightness - chroma / 2;

  let rgb: [number, number, number];
  if (hue < 60) rgb = [chroma, x, 0];
  else if (hue < 120) rgb = [x, chroma, 0];
  else if (hue < 180) rgb = [0, chroma, x];
  else if (hue < 240) rgb = [0, x, chroma];
  else if (hue < 300) rgb = [x, 0, chroma];
  else rgb = [chroma, 0, x];

  return [rgb[0] + m, rgb[1] + m, rgb[2] + m];
};

/** Luminância relativa (WCAG 2.1). */
export const relativeLuminance = (color: Hsl): number => {
  const [r, g, b] = hslToRgb(color).map((channel) =>
    channel <= 0.03928 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4),
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** Razão de contraste entre duas cores (1 a 21). */
export const contrastRatio = (a: Hsl, b: Hsl): number => {
  const [lighter, darker] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (lighter + 0.05) / (darker + 0.05);
};
