/** Whether this stored linear_batch card may still make a part of the main task: see `Store.partsCardOpen`. */
export function holdsParts(row: { state: string; payload: unknown; expiresAt: Date }, mainIssueId: string, now: Date): boolean {
  const main = (row.payload as { main?: { made?: { id?: unknown } } } | null)?.main;
  if (main === undefined) return false;
  if (row.state === 'running') return true;
  return row.state === 'pending' && row.expiresAt > now && main.made?.id === mainIssueId;
}
