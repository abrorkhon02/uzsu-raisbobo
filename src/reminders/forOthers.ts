/** The person asks to be reminded themselves, whoever else the sentence names. */
const FOR_ME = /(?<!\p{L})(?:remind me(?! and(?!\p{L}))|erinner\p{L}* mich(?! und(?!\p{L}))|напомни\p{L}* мне(?! и(?!\p{L}))|menga(?! va(?!\p{L}))[^.!?\n]{0,60}eslat\p{L}*)(?!\p{L})/iu;

const FOR_OTHERS = new RegExp(
  [
    'remind (?:me and|my|our|the|us|them|everyone|everybody|all|him|her|@)',
    '(?<!to )tell (?:them|everyone|everybody|(?:my|our|the) (?:team|group|members))',
    'erinner\\p{L}* (?:bitte )?(?:mich und|mein|meine|unser|unsere|das|die|den|alle|uns|sie|ihn)',
    '(?<!zu )sag\\p{L}* (?:ihnen|allen|(?:dem|meinem|unserem) team)',
    'напомни\\p{L}* (?:пожалуйста )?(?:мне и|моей|моим|нашей|нашим|команде|всем|им|нам|ему|ей|ребятам)',
    '(?:скажи|передай)\\p{L}* (?:им|всем|команде|ребятам)',
    '(?:jamoa\\p{L}*|guruh\\p{L}*|hammaga|ularga|bizga|menga va)[^.!?\\n]{0,60}(?:eslat|ayt)\\p{L}*',
  ]
    .map((source) => `(?<!\\p{L})(?:${source})(?!\\p{L})`)
    .join('|'),
  'iu',
);

/** Whether the person's own words ask to remind a team or other people, not themselves; English, German, Russian and Uzbek. */
export function remindsOthers(asked: string): boolean {
  return !FOR_ME.test(asked) && FOR_OTHERS.test(asked);
}
