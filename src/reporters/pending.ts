// What is left after the scan: the work vibeward hands on, written the same way every time.
//
// vibeward answers what fixed rules can answer and says so. Some questions are not of that
// kind — whether the HTML this component renders can carry a visitor's text, whether this
// route checks that the record belongs to the caller — and a rule that pretended to settle
// them would either miss most of them or fire on every file. So instead of a verdict, those
// become pending items: a fixed task, the files it is about, and why it matters. Whoever
// reads the report does the judging — the agent in a local session, the builder's own AI
// (Lovable, Bolt, v0) through the prompt, or the person.
//
// Three kinds, and the difference matters to the reader:
//   · review    — a question about code vibeward found but cannot judge.
//   · platform  — the builder's own AI scan, which covers the same ground with its credits.
//   · unchecked — an area this run did not look at, and how to cover it.
//
// Nothing here calls a model and nothing here reads the network. The items are a pure
// function of what the scan saw, so the same repository always yields the same list.

import type { CoverageEntry } from '../core/coverage.js';
import { coverage, coverageText, type CoverageLine, type Lang } from '../core/i18n.js';
import { isWeb, type Finding, type Severity } from '../core/types.js';
import type { Builder, ReviewSignals } from '../checks/review-signals.js';

export type PendingKind = 'review' | 'platform' | 'unchecked';

export interface PendingItem {
  /** Stable, never translated: an agent or a CI step keys off it. */
  id: string;
  kind: PendingKind;
  /** The task, as an instruction. */
  task: CoverageLine;
  /** Why it is worth the time. */
  why: CoverageLine;
  /**
   * Every file it is about, most important first; empty for platform and unchecked items.
   * The JSON carries them all — an agent works through the list. A report shows the first few
   * and says how many more.
   */
  files: string[];
}

/** How many files to name per item. Past this, a list is a scroll, not a lead. */
const MAX_FILES = 8;

// ---------------------------------------------------------------------------
// Building the list
// ---------------------------------------------------------------------------

const PLATFORM: Record<Builder, { task: CoverageLine; why: CoverageLine }> = {
  lovable: {
    task: coverage(
      'In Lovable, open the Security view and run the **Deep scan**.',
      'En Lovable, abre la vista Security y corre el **Deep scan**.',
    ),
    why: coverage(
      "It reads your app's logic with AI — permissions, payments, login — on your Lovable credits. vibeward's rules and Lovable's quick scan both stop at what fixed rules can see.",
      'Revisa con IA la lógica de tu app — permisos, pagos, inicio de sesión — con tus créditos de Lovable. Las reglas de vibeward y el escaneo rápido de Lovable llegan solo hasta donde ve una regla fija.',
    ),
  },
  bolt: {
    task: coverage(
      'In Bolt, open **Publish → Run security audit**.',
      'En Bolt, abre **Publish → Run security audit**.',
    ),
    why: coverage(
      'It reviews the code and the database and does not spend tokens (paid plans). Asking for an audit in the chat does spend them.',
      'Revisa el código y la base de datos sin gastar tokens (planes de pago). Pedir la auditoría en el chat sí los gasta.',
    ),
  },
  v0: {
    task: coverage(
      'In v0, write **Run a security check** in the chat.',
      'En v0, escribe **Run a security check** en el chat.',
    ),
    why: coverage(
      "v0's security check reviews the generated code with AI, on your v0 credits.",
      'El chequeo de seguridad de v0 revisa con IA el código generado, con tus créditos de v0.',
    ),
  },
  replit: {
    task: coverage(
      'In Replit, open **Security** and select **Run security scan**.',
      'En Replit, abre **Security** y elige **Run security scan**.',
    ),
    why: coverage(
      "Replit's scan checks your dependencies against known vulnerabilities, which vibeward does not.",
      'El escaneo de Replit compara tus dependencias con vulnerabilidades conocidas, algo que vibeward no hace.',
    ),
  },
};

/** The files to name and, when some were cut, how many there were — first ones first. */
function listed(all: Set<string>, first: Map<string, number> = new Map()): { files: string[] } {
  const ranked = [...first].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([f]) => f);
  return { files: [...ranked, ...[...all].filter((f) => !first.has(f)).sort()] };
}

/** Review items from what a folder scan collected. */
function reviewItems(signals: ReviewSignals): PendingItem[] {
  const items: PendingItem[] = [];
  if (signals.htmlSinks.size > 0) {
    items.push({
      id: 'review_html_sinks',
      kind: 'review',
      task: coverage(
        'Check that nothing a user typed reaches these HTML sinks without being sanitised (DOMPurify or equivalent).',
        'Revisa que nada escrito por un usuario llegue sin sanitizar (DOMPurify o equivalente) a estos lugares donde se inserta HTML.',
      ),
      why: coverage(
        'Text inserted as HTML runs as code in the next visitor’s browser (XSS): it can read their session and act as them.',
        'Un texto insertado como HTML se ejecuta como código en el navegador del siguiente visitante (XSS): puede leer su sesión y actuar en su nombre.',
      ),
      ...listed(signals.htmlSinks),
    });
  }
  if (signals.serverEntry.size > 0) {
    items.push({
      id: 'review_server_ownership',
      kind: 'review',
      task: coverage(
        'For each of these server entry points, check that it verifies who is calling and that the record they ask for is theirs — not only that they are signed in.',
        'En cada uno de estos puntos de entrada del servidor, revisa que verifique quién llama y que el registro que pide sea suyo, no solo que haya iniciado sesión.',
      ),
      why: coverage(
        'A signed-in user who changes an id in the request gets someone else’s data (IDOR). It is the most common flaw rules cannot see, because the check is about meaning, not syntax.',
        'Un usuario con sesión que cambia un id en la petición obtiene los datos de otro (IDOR). Es el fallo más común que una regla no ve, porque depende del significado, no de la sintaxis.',
      ),
      // The ones that take an id first: that is where a changed id reaches someone else's row.
      ...listed(signals.serverEntry, signals.serverWithIds),
    });
  }
  if (signals.dynamicFetch.size > 0) {
    items.push({
      id: 'review_server_fetch',
      kind: 'review',
      task: coverage(
        'These server files fetch a URL that is not fixed in the code, and they read the request. Check that the URL never comes from the caller, or is checked against an allowlist of hosts.',
        'Estos archivos del servidor piden una URL que no está fija en el código, y leen la petición. Revisa que la URL nunca venga de quien llama, o que se compare con una lista de dominios permitidos.',
      ),
      why: coverage(
        'A server that fetches whatever URL it is given can be pointed at internal addresses and cloud metadata (SSRF).',
        'Un servidor que pide cualquier URL que le pasen puede apuntarse a direcciones internas y a los metadatos de la nube (SSRF).',
      ),
      ...listed(signals.dynamicFetch),
    });
  }
  return items;
}

/** What this run did not look at, as tasks. The coverage text already says how to cover it. */
function uncheckedItems(scanned: CoverageEntry[], ignore: string[]): PendingItem[] {
  return (
    scanned
      // The website pass is quality, not security: its gaps belong in the coverage section, not
      // in a list of security work.
      .filter(
        (e) => e.status === 'not_evaluated' && !ignore.includes(e.id) && e.id !== 'website_quality',
      )
      .map((e) => ({
        id: `unchecked_${e.id}`,
        kind: 'unchecked' as const,
        task: e.detail,
        why: coverage(
          'Not checked is not the same as fine: nothing in this report speaks for this area.',
          'No revisado no es lo mismo que correcto: nada en este informe habla de esta área.',
        ),
        files: [],
      }))
  );
}

export function buildPending(input: {
  scanned: CoverageEntry[];
  signals?: ReviewSignals | null;
  builder?: Builder | null;
  /**
   * Gaps the report must still state but that are not worth a task here. A folder scan never
   * probes a live database, and says so on every run; on a repository with no Supabase in it
   * that is a true sentence and a pointless chore.
   */
  ignoreUnchecked?: string[];
  /** Database functions the public key can call, from a live probe. */
  rpcs?: string[];
}): PendingItem[] {
  const items: PendingItem[] = [];
  if (input.signals) items.push(...reviewItems(input.signals));
  if (input.rpcs && input.rpcs.length > 0) {
    items.push({
      id: 'review_public_rpcs',
      kind: 'review',
      task: coverage(
        `Anyone with the public key can call these ${input.rpcs.length} database function(s). For each one, check that it verifies who is calling and what it is allowed to touch — or revoke EXECUTE from \`anon\`.`,
        `Cualquiera con la clave pública puede llamar a estas ${input.rpcs.length} función(es) de la base de datos. En cada una, revisa que verifique quién llama y qué puede tocar, o quítale EXECUTE a \`anon\`.`,
      ),
      why: coverage(
        'A function runs with its own checks, not the table policies around it; one marked SECURITY DEFINER skips RLS entirely.',
        'Una función corre con sus propias comprobaciones, no con las políticas de las tablas; una marcada SECURITY DEFINER se salta la RLS por completo.',
      ),
      ...listed(new Set(input.rpcs.map((n) => `rpc/${n}`))),
    });
  }
  const builder = input.builder ?? input.signals?.builder ?? null;
  if (builder) {
    items.push({ id: `platform_${builder}`, kind: 'platform', ...PLATFORM[builder], files: [] });
  }
  items.push(...uncheckedItems(input.scanned, input.ignoreUnchecked ?? []));
  return items;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const TEXT = {
  en: {
    title: 'Pending — for you or your agent',
    blurb:
      'vibeward does not judge these: they need someone to read the code. Each one is a fixed task, the same on every run. Hand them to your agent, or paste the prompt below into your builder.',
    files: 'Files',
    kind: { review: 'Review', platform: 'Your builder', unchecked: 'Not checked' },
    promptTitle: 'Prompt for your builder (Lovable, Bolt, v0, Cursor…)',
    promptHead:
      'A security scanner (vibeward) checked my project. Do not change anything yet. First explain, in plain words, what you find for each point below and what you would change; I will confirm before you edit.',
    promptFix: 'Problems it found, to explain and propose a fix for:',
    promptReview: 'Things it could not judge, to review in the code:',
  },
  es: {
    title: 'Pendientes — para ti o tu agente',
    blurb:
      'vibeward no los juzga: hace falta alguien que lea el código. Cada uno es una tarea fija, igual en cada corrida. Pásaselos a tu agente, o pega el prompt de abajo en tu herramienta de IA.',
    files: 'Archivos',
    kind: { review: 'Revisar', platform: 'Tu herramienta de IA', unchecked: 'No revisado' },
    promptTitle: 'Prompt para tu herramienta de IA (Lovable, Bolt, v0, Cursor…)',
    promptHead:
      'Un escáner de seguridad (vibeward) revisó mi proyecto. No cambies nada todavía. Primero explica, en palabras simples, qué encuentras en cada punto de abajo y qué cambiarías; yo confirmo antes de que edites.',
    promptFix: 'Problemas que encontró, para explicar y proponer cómo corregirlos:',
    promptReview: 'Cosas que no pudo juzgar, para revisar en el código:',
  },
};

const PROMPT_SEVERITIES: Severity[] = ['critical', 'high', 'medium'];
/** Findings named in the prompt. A builder handed forty items fixes the first three. */
const PROMPT_FINDINGS = 10;

/**
 * The text a person pastes into their builder's chat. It is the "no terminal" version of
 * handing the pending list to an agent: the builder's AI does the judging, on their credits.
 * It asks for an explanation before any edit, because a builder told "fix these" rewrites
 * policies it does not understand — which is how the open policy got there.
 */
export function builderPrompt(
  findings: Finding[],
  items: PendingItem[],
  lang: Lang,
): string | null {
  const t = TEXT[lang];
  const fixes = findings
    .filter((f) => PROMPT_SEVERITIES.includes(f.severity) && !isWeb(f))
    .slice(0, PROMPT_FINDINGS);
  const reviews = items.filter((i) => i.kind === 'review');
  if (fixes.length === 0 && reviews.length === 0) return null;

  const lines = [t.promptHead, ''];
  if (fixes.length > 0) {
    lines.push(t.promptFix);
    fixes.forEach((f, i) => lines.push(`${i + 1}. ${f.label}${whereOf(f, lang)}`));
    lines.push('');
  }
  if (reviews.length > 0) {
    lines.push(t.promptReview);
    reviews.forEach((r, i) => {
      const files =
        r.files.length > 0 ? ` ${t.files}: ${shownFiles(r).join(', ')}${moreText(r, lang)}` : '';
      lines.push(`${i + 1}. ${coverageText(r.task, lang)}${files}`);
    });
  }
  return lines.join('\n').trim();
}

/** ` (file)` after a finding in the builder prompt; every file, for a grouped one. */
function whereOf(f: Finding, lang: Lang): string {
  if (!f.instances) return f.source ? ` (${f.source})` : '';
  const files = [...new Set(f.instances.map((p) => p.source?.split(/:\d| @ /)[0] ?? ''))].filter(
    Boolean,
  );
  const more = files.length - MAX_FILES;
  const tail = more > 0 ? (lang === 'es' ? ` y ${more} más` : ` and ${more} more`) : '';
  return files.length > 0 ? ` (${files.slice(0, MAX_FILES).join(', ')}${tail})` : '';
}

/** The files a report names; the rest are counted, and the JSON carries them all. */
export function shownFiles(item: PendingItem): string[] {
  return item.files.slice(0, MAX_FILES);
}

/** ", and 18 more" when the list was cut. */
export function moreText(item: PendingItem, lang: Lang): string {
  const n = item.files.length - shownFiles(item).length;
  if (n <= 0) return '';
  return lang === 'es' ? ` y ${n} más` : ` and ${n} more`;
}

/** The report section. Empty string when there is nothing pending. */
export function pendingMarkdown(findings: Finding[], items: PendingItem[], lang: Lang): string {
  if (items.length === 0) return '';
  const t = TEXT[lang];
  let md = `## ${t.title}\n\n${t.blurb}\n\n`;
  for (const item of items) {
    md += `- [ ] **${t.kind[item.kind]}** — ${coverageText(item.task, lang)}\n`;
    md += `  ${coverageText(item.why, lang)}\n`;
    if (item.files.length > 0) {
      md += `  ${t.files}: ${shownFiles(item)
        .map((f) => `\`${f}\``)
        .join(', ')}${moreText(item, lang)}\n`;
    }
  }
  const prompt = builderPrompt(findings, items, lang);
  if (prompt) md += `\n### ${t.promptTitle}\n\n\`\`\`text\n${prompt}\n\`\`\`\n`;
  return `${md}\n`;
}
