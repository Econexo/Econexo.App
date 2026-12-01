// Detección de versión nueva publicada. Ver components/UpdateBanner.tsx.

/** Ruta del script principal en un index.html (p. ej. /assets/index-AbC123.js). */
export function mainScriptOf(html: string): string | null {
  const match = html.match(/<script[^>]+type="module"[^>]+src="([^"]*\/assets\/[^"]+\.js)"/)
    ?? html.match(/<script[^>]+src="([^"]*\/assets\/[^"]+\.js)"[^>]+type="module"/);
  return match ? match[1] : null;
}
