// Every fixed line of the calendar commands in Telegram. Plain text, no parse mode.

export const help = 'Google Calendar: /calendar connect, /calendar status, /calendar disconnect.';
export const connectPrompt = 'Open the link to connect the Rais Google account. It works once, for 15 minutes.';
export const connectButton = 'Connect Google account';
export const notConnected = 'Google Calendar is not connected.';
export const disconnected = 'Google Calendar disconnected.';
export const disconnectedRevokeFailed =
  'Google Calendar disconnected here, but Google did not confirm the access was removed. Remove Rais at myaccount.google.com/permissions.';
export const failed = 'Something went wrong. Try again in a minute.';
export const declined = 'Google Calendar was not connected.';
export const accountDropped = 'Google Calendar disconnected: Google no longer accepts the Rais sign-in. Send /calendar connect to connect it again.';

export function connectedAs(email: string): string {
  return `Google Calendar connected as ${email}.`;
}

/** The status of the connected account: the email, the granted scopes (short names) and the Berlin time it was connected. */
export function statusConnected(email: string, scopes: readonly string[], since: string): string {
  return `Connected as ${email}.\nAccess: ${scopes.join(', ')}.\nSince ${since} (Berlin).`;
}
