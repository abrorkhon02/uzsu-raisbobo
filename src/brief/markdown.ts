import type { BriefMessage } from './types';

const SPECIAL = /[\\`*_[\]]/g;

/** Visible text of the brief's HTML as Markdown that shows it unchanged. */
const plain = (html: string): string =>
  html.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(SPECIAL, '\\$&');

const addressOf = (attribute: string): string => attribute.replace(/&quot;/g, '"').replace(/&amp;/g, '&');

/** The brief for the web chat, from the HTML Telegram gets (bold, italic, links and folded quotes), and the addresses it links. */
export function briefMarkdown({ summary, details }: Pick<BriefMessage, 'summary' | 'details'>): { markdown: string; urls: ReadonlySet<string> } {
  const urls = new Set<string>();
  const html = [summary, ...details].map((block) => block.trim()).filter((block) => block !== '').join('\n\n');
  let address = '';
  const markdown = html
    .split(/(<[^>]*>)/)
    .map((part) => {
      if (!part.startsWith('<')) return plain(part);
      if (/^<\/?b>$/.test(part)) return '**';
      if (/^<\/?i>$/.test(part)) return '*';
      const href = /^<a href="([^"]*)">$/.exec(part);
      if (href !== null) {
        address = addressOf(href[1]!);
        urls.add(address);
        return '[';
      }
      return part === '</a>' ? `](${address})` : '';
    })
    .join('');
  return { markdown, urls };
}
