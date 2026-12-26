// The workspace-qualified issue identifier scheme of the composite Linear
// client: WORKSPACE:IDENT, where WORKSPACE is a configured workspace label
// matched case-insensitively. A leaf module: it imports nothing.

/**
 * Workspaces that people know by a clearer name than their label. The label stays the one of the server keys,
 * config/departments.json and every stored id; the clearer name stands wherever a person or the model reads it, and is
 * understood wherever they give it back.
 */
const SHOWN_LABELS = { DE_IT: 'DE_EXEC_IT', DE_OPS: 'DE_OPS_INFOCOM' } as const;
type RenamedLabel = keyof typeof SHOWN_LABELS;
const STORED_LABELS: ReadonlyMap<string, string> = new Map(Object.entries(SHOWN_LABELS).map(([stored, shown]) => [shown.toLowerCase(), stored]));
const RENAMED = new RegExp(`(?<![A-Za-z0-9_/])(${Object.keys(SHOWN_LABELS).join('|')})(?![A-Za-z0-9_])`, 'g');

/** `text` with every renamed workspace label, alone or in front of an id, under the name people know; a part of an address stays. */
export function withShownLabels(text: string): string {
  return text.replace(RENAMED, (label) => SHOWN_LABELS[label as RenamedLabel]);
}

/** The stored label behind a name people use for a workspace; any other text is returned as it is. */
export function storedLabel(name: string): string {
  return STORED_LABELS.get(name.toLowerCase()) ?? name;
}

/** A tool input with the shown names turned back into labels, where a value is an id that starts with one; free text stays as it is. */
export function withStoredLabels(input: unknown): unknown {
  if (typeof input === 'string') {
    const id = /^\s*([^\s:]+)(:\S+)\s*$/.exec(input);
    return id === null || !STORED_LABELS.has(id[1]!.toLowerCase()) ? input : storedLabel(id[1]!) + id[2]!;
  }
  if (Array.isArray(input)) return input.map(withStoredLabels);
  if (input === null || typeof input !== 'object') return input;
  return Object.fromEntries(Object.entries(input).map(([key, value]) => [key, withStoredLabels(value)]));
}

/** The configured label equal, ignoring case, to `candidate`; null when none is. */
export function matchWorkspaceLabel(candidate: string, labels: readonly string[]): string | null {
  const lower = candidate.toLowerCase();
  return labels.find((label) => label.toLowerCase() === lower) ?? null;
}

/** The workspace part of a composite id (a team id such as IT:team-1); null when the id carries no prefix. */
export function idWorkspacePrefix(id: string): string | null {
  const at = id.indexOf(':');
  return at > 0 ? id.slice(0, at) : null;
}

/** WORKSPACE:IDENT when the team id carries a configured workspace label; the bare identifier otherwise. */
export function encodeIdentifier(identifier: string, teamId: string, labels: readonly string[]): string {
  const prefix = idWorkspacePrefix(teamId);
  const label = prefix === null ? null : matchWorkspaceLabel(prefix, labels);
  return label === null ? identifier : `${label}:${identifier}`;
}

/** Splits a stored identifier: the configured workspace label (null for a bare identifier) and the bare identifier. */
export function decodeIdentifier(stored: string, labels: readonly string[]): { workspace: string | null; identifier: string } {
  const at = stored.indexOf(':');
  const label = at > 0 ? matchWorkspaceLabel(stored.slice(0, at), labels) : null;
  return label === null ? { workspace: null, identifier: stored } : { workspace: label, identifier: stored.slice(at + 1) };
}

/** The upper-cased team key of an issue identifier such as OPS-12; null when it is not KEY-NUMBER. */
export function issueKey(identifier: string): string | null {
  return /^([A-Za-z0-9]+)-\d+$/.exec(identifier)?.[1]?.toUpperCase() ?? null;
}

/** Whether the team (a composite id such as DE:team-1) is in `workspace` and has the key of `identifier`; both compared ignoring case. */
export function teamHoldsIdentifier(team: { id: string; key: string }, workspace: string, identifier: string): boolean {
  const key = issueKey(identifier);
  return key !== null && team.key.toUpperCase() === key && (idWorkspacePrefix(team.id) ?? '').toLowerCase() === workspace.toLowerCase();
}
