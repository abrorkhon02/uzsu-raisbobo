import { escapeHtml, truncate } from '../text';
import { DETAILS_MARKER } from './html';

/** The summary of an answer and, when there is more to say, its details; both still Markdown. */
export interface AnswerParts {
  summary: string;
  details: string | null;
}

export type AnswerTier = 'exec' | 'member';

/** Longest details by tier, in characters of model text. */
export const MAX_DETAILS_CHARS: Record<AnswerTier, number> = { exec: 3000, member: 800 };
/** An answer whose whole text is this short goes out whole, with nothing folded. */
export const WHOLE_ANSWER_CHARS = 300;
const SHORT_SUMMARY_LINES = 3;

/** Cuts text to `max` characters at a line boundary, marking the cut with an ellipsis. */
export function capDetails(text: string, max: number): string {
  if (text.length <= max) return text;
  const room = text.slice(0, max - 1);
  const at = room.lastIndexOf('\n');
  if (at <= 0) return `${truncate(text, max).slice(0, -1).trimEnd()}…`;
  return `${room.slice(0, at).trimEnd()}…`;
}

/**
 * Splits a model answer. An answer whose whole text (without the marker line)
 * is at most WHOLE_ANSWER_CHARS is the summary alone. A longer one ends its
 * summary at a line holding exactly the marker, or else after its first
 * paragraph (three lines at most); the rest is the details, capped by tier.
 */
export function parseAnswer(text: string, tier: AnswerTier): AnswerParts {
  const lines = text.replace(/\r\n?/g, '\n').trim().split('\n');
  const marker = lines.findIndex((line) => line.trim() === DETAILS_MARKER);
  let summary: string;
  let rest: string;
  if (marker >= 0) {
    summary = lines.slice(0, marker).join('\n').trim();
    rest = lines.slice(marker + 1).join('\n').trim();
    if (summary.length === 0) {
      summary = rest;
      rest = '';
    }
    if (rest.length === 0) return { summary, details: null };
    if (`${summary}\n\n${rest}`.length <= WHOLE_ANSWER_CHARS) return { summary: `${summary}\n\n${rest}`, details: null };
  } else {
    const whole = lines.join('\n');
    if (whole.length <= WHOLE_ANSWER_CHARS) return { summary: whole, details: null };
    const paragraphEnd = lines.findIndex((line) => line.trim() === '');
    const paragraph = paragraphEnd < 0 ? lines : lines.slice(0, paragraphEnd);
    summary = paragraph.slice(0, SHORT_SUMMARY_LINES).join('\n');
    rest = [...paragraph.slice(SHORT_SUMMARY_LINES), ...(paragraphEnd < 0 ? [] : lines.slice(paragraphEnd))].join('\n').trim();
  }
  return { summary, details: rest.length === 0 ? null : capDetails(rest, MAX_DETAILS_CHARS[tier]) };
}

/** A page the answer drew on. */
export interface AnswerSource {
  title: string;
  url: string;
  /** The Notion page id, when the tool result carried or was asked for one. */
  pageId?: string;
  /** The page's country, DE or UK; set only when more than one workspace is configured, and then shown before the title. */
  workspace?: string;
}

export const MAX_SOURCES = 3;
const MAX_TITLE_CHARS = 60;

/**
 * The pages the knowledge tools returned during one answer. Pages opened with
 * get_knowledge_page win; the top search hits count only when no page was opened.
 */
export class SourceCollector {
  private readonly opened = new Map<string, AnswerSource>();
  private readonly hits = new Map<string, AnswerSource>();
  private readonly ids = new Set<string>();

  /** `labelled`: the sources carry their workspace, because more than one is configured. */
  constructor(private readonly labelled = false) {}

  /** Notes one successful tool result; anything that is not a knowledge result is ignored. */
  note(tool: string, content: string, input?: unknown): void {
    let value: unknown;
    try {
      value = JSON.parse(content);
    } catch {
      return;
    }
    if (typeof value !== 'object' || value === null) return;
    if (tool === 'get_knowledge_page') {
      const asked = typeof input === 'object' && input !== null ? (input as { id?: unknown }).id : undefined;
      const own = (value as { id?: unknown }).id;
      const opened = typeof own === 'string' ? own : asked;
      if (typeof opened === 'string') this.ids.add(opened);
      this.add(this.opened, value, typeof asked === 'string' ? asked : undefined);
    }
    else if (tool === 'search_knowledge') {
      const results = (value as { results?: unknown }).results;
      if (Array.isArray(results)) {
        for (const hit of results) {
          const id = typeof hit === 'object' && hit !== null ? (hit as { id?: unknown }).id : undefined;
          if (typeof id === 'string') this.ids.add(id);
          this.add(this.hits, hit, typeof id === 'string' ? id : undefined);
        }
      }
    }
  }

  private add(into: Map<string, AnswerSource>, value: unknown, pageId?: string): void {
    if (typeof value !== 'object' || value === null) return;
    const { title, url, workspace } = value as { title?: unknown; url?: unknown; workspace?: unknown };
    if (typeof title !== 'string' || typeof url !== 'string' || !/^https?:\/\//.test(url) || into.has(url)) return;
    const label = this.labelled && (workspace === 'DE' || workspace === 'UK') ? workspace : undefined;
    into.set(url, { title, url, ...(pageId === undefined ? {} : { pageId }), ...(label === undefined ? {} : { workspace: label }) });
  }

  /** The id of every page a knowledge tool returned, cited or not. */
  pageIds(): string[] {
    return [...this.ids];
  }

  sources(): AnswerSource[] {
    return [...(this.opened.size > 0 ? this.opened : this.hits).values()].slice(0, MAX_SOURCES);
  }
}

/** The quiet line under a summary: `📄 <a>Title</a> · 📄 <a>Title</a>`, `📄 UK · <a>Title</a>` with a workspace; empty for no sources. */
export function sourcesLine(sources: readonly AnswerSource[]): string {
  return sources
    .slice(0, MAX_SOURCES)
    .map((source) => {
      const title = truncate(source.title.replace(/\s+/g, ' ').trim(), MAX_TITLE_CHARS) || source.url;
      const country = source.workspace === undefined ? '' : `${escapeHtml(source.workspace)} · `;
      return `📄 ${country}<a href="${escapeHtml(source.url)}">${escapeHtml(title)}</a>`;
    })
    .join(' · ');
}
