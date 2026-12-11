import type { DoorLinks } from '../config';
import { escapeHtml, type Pick } from '../text';

// Every word RaisBobo says at the door of the member chat, in one place.
// Text that carries user data goes through escapeHtml (directly or via
// mention) before it is sent in HTML parse mode. A message with several
// variants is an array; the caller picks one through the injected `Pick`.
// The texts come from the retired Do'ppi Doorman; only the lines that named
// the doorman as the speaker changed.

export const DONE_BUTTON = '✅ Tayyor / Done';

/** The person a message is about: a text mention with the name when there is no username, otherwise @username. */
export interface Mentioned {
  userId: number;
  firstName: string;
  username: string | null;
}

export function mention(person: Mentioned): string {
  if (person.username) return `@${escapeHtml(person.username)}`;
  return `<a href="tg://user?id=${person.userId}">${escapeHtml(person.firstName)}</a>`;
}

/** The links the welcome points to. They come from the environment, never from the source. */
export type WelcomeLinks = DoorLinks;

/** Opening lines of the welcome; `mention` is already HTML. */
export const welcomeOpenings: ReadonlyArray<(mention: string) => string> = [
  (mention) => `🕶 ${mention}, you made it past the rope. Welcome to UzSU Germany 🇺🇿🤝🇩🇪`,
  (mention) => `🕶 ${mention}, name's on the list, do'ppi's on the head. Welcome to UzSU Germany 🇺🇿🤝🇩🇪`,
  (mention) => `🚪 ${mention}, the door opened. Don't let it go to your head. Welcome to UzSU Germany 🇺🇿🤝🇩🇪`,
  (mention) => `🍵 ${mention}, fresh face, fresh tea. Welcome to UzSU Germany 🇺🇿🤝🇩🇪`,
];

/** Closing lines of the welcome. */
export const welcomeClosings: readonly string[] = [
  "Done all 4? Press <b>Done</b> below. I'll be standing right here. Obviously.",
  "All 4 done? Press <b>Done</b>. I'll know if you're lying. I won't, but still.",
  "Finished? Press <b>Done</b> below. The button doesn't bite. I might.",
  "Done with all 4? Press <b>Done</b>. I've got nowhere else to be.",
];

/** The welcome message; opening and closing are picked independently. */
export const welcome = (mention: string, pick: Pick, links: WelcomeLinks): string => {
  const href = {
    form: escapeHtml(links.form),
    notion: escapeHtml(links.notion),
    infocomTeam: escapeHtml(links.infocomTeam),
    operationsTeam: escapeHtml(links.operationsTeam),
    infocomContent: escapeHtml(links.infocomContent),
    itTeam: escapeHtml(links.itTeam),
  };
  return `${pick(welcomeOpenings)(mention)}

🇺🇿

Dastlabki 24 soat ichida 4 ta qisqa qadamni bajaring:

1️⃣ <b>Anketa</b>: jamoamiz ro'yxati uchun <a href="${href.form}">Google-formani</a> to'ldiring

2️⃣ <a href="${href.notion}">Notion</a>ni <b>saqlab qo'ying</b>: tashkiliy ma'lumotlar uchun

3️⃣ <b>O'z jamoangiz chatiga qo'shiling:</b>
• <a href="${href.infocomTeam}">InfoCom Team</a> → ijtimoiy tarmoqlar boshqaruvi va Content Creation
• <a href="${href.operationsTeam}">Operations Team</a> → tadbirlarni tashkil etish jamoasi
• <a href="${href.infocomContent}">InfoCom Content</a> → media-kontent guruhi
• <a href="${href.itTeam}">Germany IT Team</a> → UzSU IT jamoasi

4️⃣ <b>UzSU'ni ijtimoiy tarmoqlarda kuzatib boring:</b>
<a href="https://www.linkedin.com/company/uzbekistan%E2%80%99s-students-union-in-germany/">LinkedIn</a> | <a href="https://www.instagram.com/uzsu.germany">Instagram</a> | <a href="https://t.me/uzbek_su">Telegram Channel</a> | <a href="https://linktr.ee/uzsugermany">Linktree</a>

Savollar? 👉 @asiimovA

🇬🇧

Please complete 4 short steps within your first 24 hours:

1️⃣ <b>Form</b>: complete the <a href="${href.form}">Google Form</a> for our internal list

2️⃣ <b>Bookmark our</b> <a href="${href.notion}">Notion</a>: for organizational details

3️⃣ <b>Join your team chat:</b>
• <a href="${href.infocomTeam}">InfoCom Team</a> → social media management and Content Creation
• <a href="${href.operationsTeam}">Operations Team</a> → event organization team
• <a href="${href.infocomContent}">InfoCom Content</a> → media content group
• <a href="${href.itTeam}">Germany IT Team</a> → UzSU IT Team

4️⃣ <b>Follow UzSU on social media:</b>
<a href="https://www.linkedin.com/company/uzbekistan%E2%80%99s-students-union-in-germany/">LinkedIn</a> | <a href="https://www.instagram.com/uzsu.germany">Instagram</a> | <a href="https://t.me/uzbek_su">Telegram Channel</a> | <a href="https://linktr.ee/uzsugermany">Linktree</a>

Questions? 👉 @asiimovA

${pick(welcomeClosings)}`;
};

type Variant = (mention: string) => string;

export const thanks: readonly Variant[] = [
  (mention) => `✅ ${mention}, you're on the list. Welcome in. Tea's on the left. 🍵`,
  (mention) => `✅ ${mention}, checked, stamped, approved. Don't make me regret it.`,
  (mention) => `✅ ${mention}, you're officially in. I'll stop staring now. Mostly.`,
  (mention) => `✅ ${mention}, all 4 steps? Look at you. Welcome in.`,
];

/** What a door message becomes when it can no longer be deleted. Fixed text: no user data, no mention. */
export const tombstone = '🚪 All sorted here. Nothing left to press.';

export const welcomeBack: readonly Variant[] = [
  (mention) => `👋 ${mention}, back already? Don't worry, I remember your face.`,
  (mention) => `👋 ${mention}, couldn't stay away, huh. Your spot was still warm.`,
  (mention) => `👋 ${mention}, look who's back. I never took you off the list. Emotionally.`,
  (mention) => `👋 ${mention}, welcome back. Same door, same RaisBobo, same tea.`,
];

export const reminder: readonly Variant[] = [
  (mention) => `📋 ${mention}, you're on the list, but there's no tick next to your name. Even my do'ppi is confused. 4 steps, Done button below.`,
  (mention) => `⏰ ${mention}, two days at the door. The tea has gone cold twice. 4 steps, then Done.`,
  (mention) => `🕶 ${mention}, I've been holding this door for 48 hours. My arm is tired. 4 steps, Done below.`,
  (mention) => `📋 ${mention}, the list has your name and a very sad empty box. 4 steps, Done fixes it.`,
];

/** Said when a member who had pressed Done leaves on their own; `name` is the escaped first name, plain text. */
export const goodbye: readonly Variant[] = [
  (name) => `🚪 ${name} has left the building. The tea is still warm. We'll pretend we're fine.`,
  (name) => `🕯 ${name} walked out. I held the door, as always. Nobody holds the door for me.`,
  (name) => `📋 ${name} is off the list. I crossed it out slowly, for dramatic effect.`,
  (name) => `🥀 ${name} left UzSU Germany. The do'ppi stays on, but my heart is off duty for five minutes.`,
];

/** Answers to button presses (plain text). */
export const toast = {
  notNewMember: [
    "Nice try. This button has someone else's name on it.",
    "Not your button. I'm watching.",
    "This one's reserved. Get your own welcome.",
    "Hands off. That's somebody else's door.",
  ],
  alreadyDone: [
    "You're already in. The door doesn't open wider.",
    "Already done. Pressing harder won't make it more done.",
    "You're in. Relax.",
    'Still in. Still welcome. Still not opening twice.',
  ],
  stale: 'This button is out of date.',
} as const;

/** Posted once when RaisBobo is added to the member group. */
export const arrival = "👴 Evening. RaisBobo now minds the door and Do'ppi Doorman has retired. Carry on, I'm watching.";

/** Posted once when the old Wachter bot leaves or is removed from the member group. */
export const wachterFarewell = "🚪 Wachter just left the building. Didn't greet anyone on the way out either. Consistent to the end.";

/** Posted in any other group the bot is added to, right before it leaves. */
export const wrongDoor = '🚪 Wrong door. I only work one club. Bye.';

export const pending = {
  notAdmin: [
    "Staff only. Nice do'ppi though.",
    "That list is for admins. You're not on that list.",
    "Staff only. I don't make the rules. I just enforce them, smugly.",
  ],
  none: [
    "Nobody's waiting at the door. Suspiciously quiet.",
    "Everyone's done. I'm almost disappointed.",
    'Zero pending. Even the tea is bored.',
  ],
  header: (count: number): string => `Not done yet: ${count}`,
  more: (count: number): string => `and ${count} more`,
};
