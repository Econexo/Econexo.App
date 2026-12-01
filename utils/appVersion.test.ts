import { describe, it, expect } from 'vitest';
import { mainScriptOf } from './appVersion';

describe('mainScriptOf', () => {
  it('encuentra el script principal del build de Vite', () => {
    const html = '<script src="https://cdn.tailwindcss.com"></script><script type="module" crossorigin src="/assets/index-ZeadDl0j.js"></script>';
    expect(mainScriptOf(html)).toBe('/assets/index-ZeadDl0j.js');
  });

  it('distingue dos builds distintos', () => {
    const a = mainScriptOf('<script type="module" crossorigin src="/assets/index-AAA.js"></script>');
    const b = mainScriptOf('<script type="module" crossorigin src="/assets/index-BBB.js"></script>');
    expect(a).not.toBe(b);
  });

  it('en desarrollo (sin /assets/) no encuentra nada', () => {
    expect(mainScriptOf('<script type="module" src="/index.tsx"></script>')).toBeNull();
  });
});
