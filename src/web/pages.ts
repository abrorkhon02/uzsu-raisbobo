// The small pages of rais.studentsunion.uz (privacy notice, sign-in results, errors): plain static HTML, no scripts,
// no external assets. The home page is built from site/ (see home.ts).

import { escapeText as escapeHtml } from '../format/html';

const CONTACT = 'uzsu.raisbobo@gmail.com';

const STYLE = `body{margin:0;font:16px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:#1d1d1f;background:#fafafa}
main{max-width:40rem;margin:0 auto;padding:3rem 1.25rem}
h1{font-size:1.6rem;line-height:1.25;margin:0 0 1rem}
h2{font-size:1.1rem;margin:2rem 0 .5rem}
p,li{margin:.5rem 0}
a{color:#0b57d0}
footer{margin-top:3rem;font-size:.875rem;color:#6e6e73}`;

function layout(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${body}
<footer><a href="/">Rais</a> · <a href="/privacy">Privacy</a></footer>
</main>
</body>
</html>
`;
}

export function privacyPage(): string {
  return layout(
    'Rais privacy notice',
    `<h1>Privacy notice</h1>
<p>Rais is the Telegram assistant of the Uzbekistan Students Union (UzSU). This notice covers voice messages, the Google data Rais uses and the pictures people choose for the People page.</p>
<h2>Voice messages</h2>
<p>A voice or video message to Rais is turned into text, either on UzSU's server or by the speech service ElevenLabs, as the server is set up. When our server reads voice messages, recordings in Uzbek, Russian, German and English stay on it and are sent to nobody. A recording it takes for another language, or one it fails to read or is too busy to read, is sent to ElevenLabs when that service is set up. Rais never stores the recording; the text is kept like a typed message.</p>
<h2>What Rais does with Google</h2>
<ul>
<li>One UzSU Google account is connected to Rais, once, by an administrator. Members connect no account and share no calendar.</li>
<li>Rais creates and changes events in that account's calendar, and Google sends the invitations, only when the team asks for it in Telegram.</li>
<li>Rais can change the access setting of the Google Meet calls it creates, so that invited people can join.</li>
<li>The email address of the connected account is read to check that it is the right one.</li>
</ul>
<h2>How it is stored</h2>
<p>Only the connected account's Google refresh token, the key that lets Rais act for it, is stored. It is encrypted on UzSU's server in Germany. It is never sold or shared, and Google data is never used for advertising or to train AI models.</p>
<p>Rais's use of information received from Google APIs adheres to the <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including the Limited Use requirements.</p>
<h2>Pictures on the People page</h2>
<p>Whoever has a confirmed position in UzSU may add a photo or choose an avatar. It is kept in Rais's own database, without the place and other hidden data of the photo, and only those who may open the People page in Rais see it. It is deleted when its person removes it, when the UzSU leadership above them removes it, or when their last position ends. Backups keep a deleted picture for up to a month.</p>
<h2>Disconnecting</h2>
<p>The administrator sends <code>/calendar disconnect</code> to Rais in Telegram. Rais then revokes its access at Google and deletes the stored token.</p>
<h2>Contact</h2>
<p><a href="mailto:${CONTACT}">${CONTACT}</a></p>`,
  );
}

/** A short result page of the sign-in flow. */
export function messagePage(title: string, lines: readonly string[]): string {
  return layout(title, `<h1>${escapeHtml(title)}</h1>\n${lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('\n')}`);
}

export const PAGES = {
  connected: (): string => messagePage('Connected', ['Connected. You can close this tab.']),
  notConnected: (): string => messagePage('Not connected', ['Google Calendar was not connected. You can close this tab.']),
  linkInvalid: (): string =>
    messagePage('Link no longer valid', ['This link has expired or was already used. Send /calendar connect to Rais in Telegram for a new one.']),
  missingScopes: (permissions: readonly string[]): string =>
    messagePage('Permission missing', [
      `Rais needs this permission to connect: ${permissions.join('; ')}.`,
      'Send /calendar connect to Rais in Telegram and allow it on the Google screen.',
    ]),
  wrongAccount: (): string => messagePage('Not connected', ['This account cannot be connected.']),
  noRefreshToken: (): string =>
    messagePage('Not connected', ['Google did not grant lasting access. Send /calendar connect to Rais in Telegram and try again.']),
  failed: (): string => messagePage('Not connected', ['Something went wrong. Send /calendar connect to Rais in Telegram and try again.']),
  notFound: (): string => messagePage('Not found', ['There is no page at this address.']),
  methodNotAllowed: (): string => messagePage('Not allowed', ['This address only answers GET requests.']),
  error: (): string => messagePage('Something went wrong', ['Try again in a minute.']),
};
