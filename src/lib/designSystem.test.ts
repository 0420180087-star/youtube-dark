/**
 * Testa o design system de verdade: lê os tokens de `src/index.css` e confere
 * os contrastes WCAG dos pares que a interface usa. Também garante que o tema
 * é escuro único (sem bloco claro).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { contrastRatio, parseCssHslVars } from './contrast';

// Lê o CSS de verdade (o `?raw` do Vite não é aplicado no ambiente de teste).
const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');

const vars = parseCssHslVars(css);
const ratio = (a: string, b: string) => {
  const first = vars[a];
  const second = vars[b];
  if (!first || !second) throw new Error(`Token ausente: --${first ? b : a}`);
  return contrastRatio(first, second);
};

/** Pares texto/fundo que precisam de AA (4.5:1) para texto normal. */
const AA_PAIRS: Array<[string, string]> = [
  ['background', 'foreground'],
  ['card', 'card-foreground'],
  ['background', 'muted-foreground'],
  ['muted', 'muted-foreground'],
  ['background', 'primary'],
  ['primary', 'primary-foreground'],
  ['secondary', 'secondary-foreground'],
  ['destructive', 'destructive-foreground'],
  ['warning', 'warning-foreground'],
  ['success', 'success-foreground'],
  ['info', 'info-foreground'],
  ['background', 'text-subtle'],
  ['surface', 'text-muted'],
  ['surface', 'text-strong'],
  ['sidebar-background', 'sidebar-foreground'],
];

/** Pares de leitura longa que devem ter AAA (7:1). */
const AAA_PAIRS: Array<[string, string]> = [
  ['background', 'foreground'],
  ['card', 'card-foreground'],
  ['sidebar-background', 'sidebar-foreground'],
];

describe('design system — tokens', () => {
  it('define o conjunto essencial de tokens HSL', () => {
    for (const token of [
      'background', 'foreground', 'card', 'card-foreground', 'primary',
      'secondary', 'muted', 'accent', 'border', 'ring', 'surface',
      'surface-raised', 'text-strong', 'text-muted', 'text-subtle',
      'brand', 'brand-strong', 'brand-foreground', 'success', 'warning',
      'danger', 'info', 'focus-ring',
    ]) {
      expect(vars[token], `--${token} ausente ou fora do formato HSL`).toBeTruthy();
    }
  });

  it('é um tema escuro único (sem fundo claro)', () => {
    expect(css).toMatch(/color-scheme:\s*dark/);
    expect(vars.background.l).toBeLessThan(10);
    expect(vars.foreground.l).toBeGreaterThan(80);
    expect(css).not.toMatch(/--background:\s*0\s+0%\s+100%/);
  });

  it('mantém os contrastes mínimos AA nos pares de texto', () => {
    for (const [bg, fg] of AA_PAIRS) {
      expect(ratio(bg, fg), `${fg} sobre ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('mantém AAA onde há leitura longa', () => {
    for (const [bg, fg] of AAA_PAIRS) {
      expect(ratio(bg, fg), `${fg} sobre ${bg}`).toBeGreaterThanOrEqual(7);
    }
  });
});
