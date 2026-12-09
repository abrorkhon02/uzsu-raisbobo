import { describe, expect, it } from 'vitest';
import { ConfigError, parseEnv } from '../../src/config';

const BASE = {
  BOT_TOKEN: '123456:TEST-TOKEN-NOT-A-REAL-TELEGRAM-TOKEN',
  ANTHROPIC_API_KEY: 'test-anthropic-key-0000000000',
  LINEAR_API_KEY: 'test-linear-key-00000000000000',
  DATABASE_URL: 'postgresql://raisbobo:pw@127.0.0.1:5432/raisbobo?schema=public',
  GROUP_CHAT_ID: '-1001234567890',
};

const LINKS = {
  LINK_FORM: 'https://forms.example/form',
  LINK_NOTION: 'https://notion.example/page',
  LINK_INFOCOM_TEAM: 'https://t.example/+infocom-team',
  LINK_OPERATIONS_TEAM: 'https://t.example/+operations',
  LINK_INFOCOM_CONTENT: 'https://t.example/+infocom-content',
  LINK_IT_TEAM: 'https://t.example/+it-team',
};

const GOOD_ENV = { ...BASE, MEMBER_GROUP_CHAT_ID: '-1009876543210', ...LINKS };
const LINK_VARIABLES = Object.keys(LINKS) as (keyof typeof LINKS)[];

describe('the door settings of parseEnv', () => {
  it('leaves the door off, with no link needed, when MEMBER_GROUP_CHAT_ID is unset or empty', () => {
    expect(parseEnv(BASE).door).toBeNull();
    expect(parseEnv({ ...BASE, MEMBER_GROUP_CHAT_ID: '' }).door).toBeNull();
    expect(parseEnv({ ...BASE, ...LINKS }).door).toBeNull();
  });

  it('reads the member chat, the links and the defaults when the door is on', () => {
    expect(parseEnv(GOOD_ENV).door).toEqual({
      memberGroupChatId: -1009876543210,
      reminderHours: 48,
      links: {
        form: LINKS.LINK_FORM,
        notion: LINKS.LINK_NOTION,
        infocomTeam: LINKS.LINK_INFOCOM_TEAM,
        operationsTeam: LINKS.LINK_OPERATIONS_TEAM,
        infocomContent: LINKS.LINK_INFOCOM_CONTENT,
        itTeam: LINKS.LINK_IT_TEAM,
      },
      observerUserIds: [],
    });
  });

  it.each(['1009876543210', 'abc', '-100.5', '-1'])('rejects the member chat id %s', (value) => {
    expect(() => parseEnv({ ...GOOD_ENV, MEMBER_GROUP_CHAT_ID: value })).toThrow(/MEMBER_GROUP_CHAT_ID/);
  });

  it('refuses the Superheroes group as the member chat', () => {
    expect(() => parseEnv({ ...GOOD_ENV, MEMBER_GROUP_CHAT_ID: BASE.GROUP_CHAT_ID })).toThrow(
      /MEMBER_GROUP_CHAT_ID: must not be the same chat as GROUP_CHAT_ID/,
    );
  });

  it('reads WACHTER_USER_ID as a number, and treats it as unset when empty', () => {
    expect(parseEnv({ ...GOOD_ENV, WACHTER_USER_ID: '615864162' }).door?.wachterUserId).toBe(615864162);
    expect(parseEnv({ ...GOOD_ENV, WACHTER_USER_ID: '' }).WACHTER_USER_ID).toBeUndefined();
    expect(parseEnv({ ...GOOD_ENV, WACHTER_USER_ID: '' }).door).not.toHaveProperty('wachterUserId');
    expect(() => parseEnv({ ...GOOD_ENV, WACHTER_USER_ID: '@wachter_bot' })).toThrow(/WACHTER_USER_ID/);
  });

  it('reads OBSERVER_USER_IDS as a list of numbers, allowing spaces, and as none when unset or empty', () => {
    expect(parseEnv({ ...GOOD_ENV, OBSERVER_USER_IDS: '111,222' }).door?.observerUserIds).toEqual([111, 222]);
    expect(parseEnv({ ...GOOD_ENV, OBSERVER_USER_IDS: ' 111 ,  222,333 ' }).door?.observerUserIds).toEqual([111, 222, 333]);
    expect(parseEnv({ ...GOOD_ENV, OBSERVER_USER_IDS: '5123456789' }).door?.observerUserIds).toEqual([5123456789]);
    expect(parseEnv({ ...GOOD_ENV, OBSERVER_USER_IDS: '' }).door?.observerUserIds).toEqual([]);
    expect(parseEnv({ ...GOOD_ENV, OBSERVER_USER_IDS: '   ' }).door?.observerUserIds).toEqual([]);
    expect(parseEnv(GOOD_ENV).door?.observerUserIds).toEqual([]);
  });

  it.each(['abc', '111,@bob', '111,,222', '111,', '-5', '1234567890123456', '12.5'])(
    'rejects OBSERVER_USER_IDS %s naming the rule and not the value',
    (value) => {
      expect(() => parseEnv({ ...GOOD_ENV, OBSERVER_USER_IDS: value })).toThrow(ConfigError);
      expect(() => parseEnv({ ...GOOD_ENV, OBSERVER_USER_IDS: value })).toThrow(/OBSERVER_USER_IDS: must be comma-separated numeric Telegram user ids/);
      try {
        parseEnv({ ...GOOD_ENV, OBSERVER_USER_IDS: value });
      } catch (error) {
        expect((error as Error).message).not.toContain(value);
      }
    },
  );

  it.each(LINK_VARIABLES)('requires %s when the door is on', (name) => {
    const { [name]: _omitted, ...rest } = GOOD_ENV;
    expect(() => parseEnv(rest)).toThrow(new RegExp(`${name}: is required when MEMBER_GROUP_CHAT_ID is set`));
    expect(() => parseEnv({ ...GOOD_ENV, [name]: '' })).toThrow(new RegExp(`${name}: is required`));
  });

  it.each(['http://forms.example/x', 'forms.example/x', 'javascript:alert(1)', 'https://a.example/"x', 'https://a.example/<x>', 'https://a.example/ x', 'tg://resolve?domain=x'])(
    'rejects the link %s naming the rule and not the value',
    (value) => {
      for (const name of LINK_VARIABLES) {
        expect(() => parseEnv({ ...GOOD_ENV, [name]: value })).toThrow(new RegExp(`${name}: must be an https:// URL`));
        try {
          parseEnv({ ...GOOD_ENV, [name]: value });
        } catch (error) {
          expect((error as Error).message).not.toContain(value);
        }
      }
    },
  );

  it('reads REMINDER_HOURS, defaults it to 48 and treats it as unset when empty', () => {
    expect(parseEnv(GOOD_ENV).door?.reminderHours).toBe(48);
    expect(parseEnv({ ...GOOD_ENV, REMINDER_HOURS: '48' }).door?.reminderHours).toBe(48);
    expect(parseEnv({ ...GOOD_ENV, REMINDER_HOURS: '' }).REMINDER_HOURS).toBe(48);
  });

  it.each(['-1', '0', '1.5', 'a day', '1', '24', '720', '721'])('rejects the reminder delay %s', (value) => {
    expect(() => parseEnv({ ...GOOD_ENV, REMINDER_HOURS: value })).toThrow(/REMINDER_HOURS/);
  });

  it('explains that the reminder text is written for 48 hours', () => {
    expect(() => parseEnv({ ...GOOD_ENV, REMINDER_HOURS: '24' })).toThrow(/REMINDER_HOURS.*48/);
  });

  it('never echoes a door value in its error', () => {
    try {
      parseEnv({ ...GOOD_ENV, MEMBER_GROUP_CHAT_ID: '-12', LINK_FORM: 'http://secret.example/x', OBSERVER_USER_IDS: 'hunter2' });
      expect.unreachable();
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toContain('MEMBER_GROUP_CHAT_ID');
      expect(message).toContain('LINK_FORM');
      expect(message).toContain('OBSERVER_USER_IDS');
      expect(message).not.toContain('secret.example');
      expect(message).not.toContain('hunter2');
    }
  });
});
