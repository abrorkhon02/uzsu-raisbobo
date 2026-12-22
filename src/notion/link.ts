const HEX_ID = /([0-9a-f]{32})$/i;
const DASHED_ID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

function isNotionHost(host: string): boolean {
  return host === 'notion.so' || host === 'www.notion.so' || host === 'app.notion.com' || host.endsWith('.notion.site');
}

/** Lowercase dashed form of 32 hex characters, the form the Notion API reports page ids in. */
function dashed(hex: string): string {
  const h = hex.toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * The page id inside a Notion page link, in the API's dashed form, or null
 * when the text is not a link to a Notion page. The id is the trailing 32 hex
 * characters of the last path segment, with or without dashes; the query
 * string and the fragment are ignored.
 */
export function notionPageIdFromLink(text: string): string | null {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return null;
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !isNotionHost(url.hostname.toLowerCase())) return null;
  return pageIdOfPath(url);
}

/** The page id at the end of an address's path, on whatever host. */
function pageIdOfPath(url: URL): string | null {
  const segments = url.pathname.split('/').filter((part) => part.length > 0);
  const last = segments.at(-1);
  if (last === undefined) return null;
  const withDashes = DASHED_ID.exec(last);
  if (withDashes) return withDashes[1]!.toLowerCase();
  const plain = HEX_ID.exec(last);
  return plain ? dashed(plain[1]!) : null;
}

/**
 * The Notion page an address found on the web shows: its id, `unknown` when the address is Notion's but does not say
 * which page, undefined when it is not Notion's. Every host of Notion counts, and an address that opens a second page
 * over the first (`p`) is unknown.
 */
export function notionPageOnWeb(address: string): string | undefined {
  const url = new URL(address);
  if (!/(?:^|\.)notion\.(?:so|com|site)\.?$/i.test(url.hostname)) return undefined;
  return (url.searchParams.has('p') ? null : pageIdOfPath(url)) ?? 'unknown';
}
