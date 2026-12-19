// Who gets which kind of answer to a code question, and the filter that keeps a
// plain answer free of technical detail.

export type CodeMode = 'technical' | 'plain';

export interface CodeModeInput {
  /** The asker is exec tier. */
  exec: boolean;
  /** The asker is a member of an IT exec group right now, read past the membership cache. */
  itMember: boolean;
  /** The chat is a private chat. */
  privateChat: boolean;
  /** The chat is a configured exec group whose team is `it`. */
  itGroup: boolean;
}

/**
 * The one decision of the answer's depth, made once before the sub-agent
 * starts. Technical needs leadership or a member of an IT exec group, asking
 * in a private chat or in an IT exec group, where everyone who reads the reply
 * is IT. Everywhere else plain, leadership exec groups and member groups
 * included: people outside IT read the answer there.
 */
export function codeMode(input: CodeModeInput): CodeMode {
  const entitled = input.exec || input.itMember;
  const itAudience = input.privateChat || input.itGroup;
  return entitled && itAudience ? 'technical' : 'plain';
}

/** The fixed answer when a plain answer cannot be given without technical detail. */
export const PLAIN_FALLBACK = 'That one needs technical detail. The IT team of your branch can answer it, or Global IT if your branch has none.';

/** More than this share of a plain answer removed means it was mostly technical. */
const MAX_REMOVED_SHARE = 0.3;

/** Product names that look like camel case and stay. */
const KEEP_WORDS = new Set(['UzSU', 'RaisBobo', 'WhatsApp', 'YouTube', 'LinkedIn', 'iPhone']);

const SENSITIVE_PATTERNS: readonly RegExp[] = [
  // Token-like strings.
  /-----BEGIN[\s\S]*?(?:-----END[^\n]*|$)/g,
  /\b(?:github_pat_|ghp_|sk_live_|rk_live_)[A-Za-z0-9_]+/g,
  /\bsk-[A-Za-z0-9_-]{8,}/g,
  /\bxox[A-Za-z]?-?[A-Za-z0-9-]{8,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\[masked\]/g,
  /\b(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{24,}\b/g,
  // URLs, hosts and addresses.
  /\bhttps?:\/\/\S+/gi,
  /\bwww\.\S+/gi,
  /\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g,
  /\blocalhost(?::\d+)?\b/gi,
  /\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|dev|app|uz|de|uk|ru|cloud|co|ai|me|info|xyz|edu)\b(?::\d+)?(?:\/\S*)?/gi,
  // File paths and file names.
  /(?:\.{0,2}\/)?(?:[\w.@-]+\/)+[\w.@-]+\.\w{1,8}\b/g,
  /\b(?:src|apps?|lib|packages?|tests?|config|prisma|docs|server|public|scripts|components|pages|api|node_modules)\/[\w./@-]*/g,
  /\b[\w-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|ya?ml|py|sql|env|md|prisma|html|css|scss|sh|toml|lock)\b/gi,
  // Identifiers.
  /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g,
  /\b[A-Za-z_]\w*(?:\.[A-Za-z_]\w+)+(?:\([^)]*\))?/g,
  /\b[A-Za-z_]\w*\(\)/g,
];

/** A camelCase or PascalCase identifier with an inner capital, unless a known product name. */
const CAMEL = /\b(?:[a-z]+(?:[A-Z][a-z0-9]*)+|[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)+)\b/g;

/**
 * The deterministic filter of a plain answer: code, paths, URLs, hosts, IPs and
 * identifiers removed. When more than 30% of the text had to go, the answer was
 * mostly technical and the fixed line replaces it.
 */
export function sanitizePlain(text: string): string {
  const original = text.length;
  if (original === 0) return PLAIN_FALLBACK;
  let out = text;
  let removed = 0;
  const strip = (pattern: RegExp, keep?: (match: string) => boolean): void => {
    out = out.replace(pattern, (match) => {
      if (keep?.(match)) return match;
      removed += match.length;
      return '';
    });
  };
  strip(/```[\s\S]*?(?:```|$)/g);
  strip(/`[^`\n]*`/g);
  for (const pattern of SENSITIVE_PATTERNS) strip(pattern, (match) => KEEP_WORDS.has(match));
  strip(CAMEL, (match) => KEEP_WORDS.has(match));
  if (removed / original > MAX_REMOVED_SHARE) return PLAIN_FALLBACK;
  const cleaned = out
    .replace(/\(\s*\)/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ +([,.;:!?])/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return cleaned.length === 0 ? PLAIN_FALLBACK : cleaned;
}
