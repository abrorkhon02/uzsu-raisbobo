import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { lines } from '../../src/copy';
import { createHarness, GROUP_ID, HOUR, join, leave, press, testPrisma, TG, usingPrisma, type Harness } from '../helpers/doorHarness';
import { chatMemberUpdate, groupText, privateText, user } from '../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DAY = 24 * HOUR;

describe('/pending', () => {
  it('lists the members who joined and have not pressed Done, oldest first, with the join date as mentions', async () => {
    await join(h, TG.bek); // 28.10
    await h.advance(DAY);
    await join(h, TG.hidden); // 29.10
    await h.advance(DAY);
    const amina = await join(h, TG.amina); // 30.10, then done
    await press(h, TG.amina, amina);
    await h.advance(DAY);
    await join(h, TG.dilnoza); // 31.10, then left
    await leave(h, TG.dilnoza);
    await h.advance(DAY);
    await join(h, TG.bigId); // 01.11
    h.tg.reset();

    await h.send(privateText(TG.admin, '/pending'));

    const sent = h.tg.callsOf('sendMessage');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.chat_id).toBe(TG.admin.id);
    expect(sent[0]!.payload.text).toBe(
      [
        'Not done yet: 3',
        '1. @bekzod_n · 28.10.2026',
        '2. <a href="tg://user?id=7998">Hidden</a> · 29.10.2026',
        '3. @big_id_user · 01.11.2026',
      ].join('\n'),
    );
  });

  it('says so when nobody is pending', async () => {
    await h.send(privateText(TG.admin, '/pending'));

    expect(h.tg.lastTextTo(TG.admin.id)).toBe("Nobody's waiting at the door. Suspiciously quiet.");
  });

  it('is refused to a member who is not an administrator', async () => {
    h.tg.setStatus(GROUP_ID, TG.stranger.id, 'member');
    await join(h, TG.amina);
    h.tg.reset();

    await h.send(privateText(TG.stranger, '/pending'));

    expect(h.tg.textsTo(TG.stranger.id)).toEqual(["Staff only. Nice do'ppi though."]);
  });

  it('is refused to someone who is not in the group at all', async () => {
    await h.send(privateText(TG.stranger, '/pending'));

    expect(h.tg.textsTo(TG.stranger.id)).toEqual(["Staff only. Nice do'ppi though."]);
  });

  it('is allowed to the owner of the group', async () => {
    h.tg.setStatus(GROUP_ID, TG.stranger.id, 'creator');

    await h.send(privateText(TG.stranger, '/pending'));

    expect(h.tg.lastTextTo(TG.stranger.id)).toBe("Nobody's waiting at the door. Suspiciously quiet.");
  });

  it('checks the group live on every call', async () => {
    await h.send(privateText(TG.admin, '/pending'));
    expect(h.tg.lastTextTo(TG.admin.id)).toBe("Nobody's waiting at the door. Suspiciously quiet.");

    h.tg.setStatus(GROUP_ID, TG.admin.id, 'member');
    await h.send(privateText(TG.admin, '/pending'));

    expect(h.tg.lastTextTo(TG.admin.id)).toContain('Staff only');
    expect(h.tg.callsOf('getChatMember')).toHaveLength(2);
    expect(h.tg.callsOf('getChatMember')[0]!.payload).toMatchObject({ chat_id: GROUP_ID, user_id: TG.admin.id });
  });

  it('is refused when Telegram cannot confirm the person is an administrator', async () => {
    h.tg.failNext('getChatMember', 400, 'Bad Request: user not found');

    await h.send(privateText(TG.admin, '/pending'));

    expect(h.tg.lastTextTo(TG.admin.id)).toContain('Staff only');
  });

  it('does nothing in the group, even for an administrator', async () => {
    await join(h, TG.amina);
    h.tg.reset();

    await h.send(groupText(TG.admin, GROUP_ID, '/pending'));

    expect(h.tg.calls).toEqual([]);
  });

  it('stays below the message limit and says how many more there are', async () => {
    for (let i = 0; i < 150; i += 1) {
      await h.send(chatMemberUpdate(GROUP_ID, user(20000 + i, `Member${i}`, `member_${i}_name`), 'left', 'member'));
    }
    h.tg.reset();

    await h.send(privateText(TG.admin, '/pending'));

    const text = h.tg.lastTextTo(TG.admin.id);
    const lines = text.split('\n');
    expect(lines[0]).toBe('Not done yet: 150');
    expect(text.length).toBeLessThan(4096);
    const listed = lines.filter((line) => /^\d+\. /.test(line)).length;
    expect(listed).toBeGreaterThan(50);
    expect(listed).toBeLessThan(150);
    expect(lines.at(-1)).toBe(`and ${150 - listed} more`);
  });
});

describe('/start and /help', () => {
  const start = lines.start[0];

  it('/start stays RaisBobo\'s own greeting and gets no door line', async () => {
    await h.send(privateText(TG.amina, '/start'));

    expect(h.tg.messagesTo(TG.amina.id).map((c) => c.payload.text)).toEqual([start]);
    expect(start).not.toContain('Doorman');
  });

  it('/help is not a door command: a stranger gets silence, as everywhere else', async () => {
    await h.send(privateText(TG.stranger, '/help'));
    await h.send(privateText(TG.stranger, '/start'));

    expect(h.tg.calls).toEqual([]);
  });

  it.each(['/start', '/help'])('%s is not answered in the member chat', async (command) => {
    await h.send(groupText(TG.stranger, GROUP_ID, command));

    expect(h.tg.calls).toEqual([]);
  });
});
