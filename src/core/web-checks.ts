// The website checks, by id, with what each one is called in the report.
//
// This is vocabulary, not logic: the rules that emit these ids live in `checks/web.ts`. It sits
// in `core/` because three layers read it — the config (only these ids can be silenced), the
// report (it lists what passed, not only what failed) and the checks themselves.

export interface WebCheck {
  id: string;
  label: string;
  /** The label in Spanish, for `--lang es`. */
  es: string;
}

/**
 * Every check `checks/web.ts` can emit, in report order. `checkWeb` only returns failures,
 * so the report needs this list to also show what passed — "6 of 18 checks passed" is
 * the line an owner acts on, and a report of nothing but problems reads as noise.
 * Keep in sync with the ids emitted there.
 */
export const WEB_CHECKS: WebCheck[] = [
  {
    id: 'web_robots_blocks_ai',
    label: 'robots.txt lets AI crawlers in',
    es: 'robots.txt deja entrar a los rastreadores de IA',
  },
  {
    id: 'web_ai_block_incomplete',
    label: 'AI crawlers blocked as declared',
    es: 'Rastreadores de IA bloqueados como se declaró',
  },
  { id: 'web_empty_html', label: 'HTML carries real content', es: 'El HTML trae contenido real' },
  { id: 'web_broken_assets', label: 'No broken assets', es: 'Sin recursos rotos' },
  {
    id: 'web_console_errors',
    label: 'No JavaScript errors on load',
    es: 'Sin errores de JavaScript al cargar',
  },
  {
    id: 'web_duplicate_titles',
    label: 'Each page has its own <title>',
    es: 'Cada página tiene su propio <title>',
  },
  { id: 'web_missing_title', label: '<title> present', es: '<title> presente' },
  { id: 'web_missing_meta_description', label: 'Meta description', es: 'Meta description' },
  { id: 'web_missing_og', label: 'Open Graph tags', es: 'Etiquetas Open Graph' },
  { id: 'web_missing_canonical', label: 'Canonical URL', es: 'URL canónica' },
  {
    id: 'web_missing_structured_data',
    label: 'Structured data (JSON-LD)',
    es: 'Datos estructurados (JSON-LD)',
  },
  {
    id: 'web_h1_structure',
    label: 'Exactly one <h1> per page',
    es: 'Exactamente un <h1> por página',
  },
  { id: 'web_missing_sitemap', label: 'sitemap.xml', es: 'sitemap.xml' },
  { id: 'web_missing_llms_txt', label: 'llms.txt', es: 'llms.txt' },
  {
    id: 'web_missing_lang',
    label: 'lang attribute on <html>',
    es: 'Atributo lang en <html>',
  },
  { id: 'web_missing_alt', label: 'Images have alt text', es: 'Las imágenes tienen texto alt' },
  {
    id: 'web_missing_404',
    label: 'Unknown URLs return 404',
    es: 'Las URLs inexistentes devuelven 404',
  },
  { id: 'web_missing_favicon', label: 'Favicon', es: 'Favicon' },
  { id: 'web_heavy_bundle', label: 'JavaScript under 1 MB', es: 'JavaScript por debajo de 1 MB' },
];
