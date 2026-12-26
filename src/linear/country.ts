export const COUNTRIES = ['DE', 'UK'] as const;
export type WorkspaceCountry = (typeof COUNTRIES)[number];

const COUNTRY_LABEL = /^(DE|UK)_/i;

/** The country of a Linear workspace, told by the prefix of its label (DE_IT, UK_EXEC); null for any other label. */
export function workspaceCountry(label: string): WorkspaceCountry | null {
  const match = COUNTRY_LABEL.exec(label);
  return match ? (match[1]!.toUpperCase() as WorkspaceCountry) : null;
}

/** The names people know the workspaces by. */
const WORKSPACE_NAMES: Readonly<Record<string, string>> = { DE_IT: 'Germany Exec & IT', DE_OPS: 'Germany', UK_OPS: 'UK', UK_EXEC: 'UK Exec' };

/** What a person is shown for a workspace label; an unnamed one reads as its label. */
export function workspaceName(label: string): string {
  return WORKSPACE_NAMES[label.toUpperCase()] ?? label.replace(/_/g, ' ');
}
