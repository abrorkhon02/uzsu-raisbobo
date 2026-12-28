export const REQUIRED_PRIVATE = "Add your details and I'll answer that.";
export const REQUIRED_GROUP = "Add your details first and I'll answer.";
export const ADD_DETAILS_BUTTON = 'Add your details';
export const COMPLETE_DETAILS_BUTTON = 'Complete your details';
export const DETAILS_NOTES = [
  "We talk all the time and I still don't have your full details. Awkward. Fix that and I can send you meeting invites too.",
  "Small confession. I'm answering someone I barely know. Tell me who you are and I'll be even more useful.",
  "You know everything about me. I'm missing a few things about you.",
] as const;
export const ADD_POSITION_TEXT = 'Add your position so it can be confirmed.';
export const ADD_POSITION_BUTTON = 'Add your position';
export const OWN_DETAILS_TEXT = 'Here are your details.';
export const OWN_DETAILS_BUTTON = 'Your details';
export const EXISTING_MEMBERS_POST = 'Add your details so meeting invites reach you.';

/** The one greeting of the people who just joined; the names come in as safe HTML. */
export function welcomeText(names: readonly string[]): string {
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
  return `Welcome, ${list}, tell us who you are.`;
}
