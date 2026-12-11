import { afterAll, describe, expect, it } from 'vitest';
import { createHarness, GROUP_ID, HOUR, join, leave, press, testPrisma, TG, usingPrisma } from '../helpers/doorHarness';
import { specTombstone } from '../helpers/doorSpec';
import { groupText, privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

/** A picker that returns the n-th variant (1-based) of every family. */
const nth =
  (n: number) =>
  <T>(variants: readonly T[]): T =>
    variants[n - 1]!;

const WELCOME_TAIL_MARKER = 'Questions? 👉 @asiimovA';

describe('text rotation through the injected picker', () => {
  it('picks the welcome opening and closing independently', async () => {
    const picks = [2, 3]; // opening first, then closing
    const h = await createHarness({ pick: (variants) => variants[picks.shift()! - 1]! });

    const welcome = await join(h, TG.amina);

    const lines = welcome.html.split('\n');
    expect(lines[0]).toBe("🕶 @aminak, name's on the list, do'ppi's on the head. Welcome to UzSU Germany 🇺🇿🤝🇩🇪");
    expect(lines.at(-1)).toBe("Finished? Press <b>Done</b> below. The button doesn't bite. I might.");
    expect(welcome.html).toContain(WELCOME_TAIL_MARKER);
  });

  it.each([
    [1, '🕶 @aminak, you made it past the rope. Welcome to UzSU Germany 🇺🇿🤝🇩🇪', "Done all 4? Press <b>Done</b> below. I'll be standing right here. Obviously."],
    [3, '🚪 @aminak, the door opened. Don\'t let it go to your head. Welcome to UzSU Germany 🇺🇿🤝🇩🇪', "Finished? Press <b>Done</b> below. The button doesn't bite. I might."],
    [4, '🍵 @aminak, fresh face, fresh tea. Welcome to UzSU Germany 🇺🇿🤝🇩🇪', "Done with all 4? Press <b>Done</b>. I've got nowhere else to be."],
  ])('uses variant %i of the welcome', async (n, opening, closing) => {
    const h = await createHarness({ pick: nth(n) });

    const lines = (await join(h, TG.amina)).html.split('\n');

    expect(lines[0]).toBe(opening);
    expect(lines.at(-1)).toBe(closing);
  });

  it('shows the thanks pick once, on the pressed reminder, with the welcome a tombstone', async () => {
    let next = 0;
    const h = await createHarness({ reminderHours: 48, pick: (variants) => variants[next++ % variants.length]! });
    const welcome = await join(h, TG.amina);
    await h.advance(48 * HOUR);
    const reminder = h.tg.latestShown(GROUP_ID);
    next = 1; // a single pick yields variant 2; a second pick would yield variant 3

    await press(h, TG.amina, reminder);

    const expected = "✅ @aminak, checked, stamped, approved. Don't make me regret it.";
    expect(h.tg.message(GROUP_ID, reminder.messageId).html).toBe(expected);
    expect(h.tg.message(GROUP_ID, welcome.messageId).html).toBe(specTombstone);
  });

  it('uses variant 3 of the welcome back', async () => {
    const h = await createHarness({ pick: nth(3) });
    const welcome = await join(h, TG.amina);
    await press(h, TG.amina, welcome);
    await leave(h, TG.amina);

    await join(h, TG.amina);

    expect(h.tg.latestShown(GROUP_ID).html).toBe("👋 @aminak, look who's back. I never took you off the list. Emotionally.");
  });

  it('uses variant 4 of the reminder', async () => {
    const h = await createHarness({ reminderHours: 48, pick: nth(4) });
    await join(h, TG.amina);

    await h.advance(48 * HOUR);

    expect(h.tg.latestShown(GROUP_ID).html).toBe('📋 @aminak, the list has your name and a very sad empty box. 4 steps, Done fixes it.');
  });

  it('uses variants of the two button popups', async () => {
    const h = await createHarness({ pick: nth(2) });
    const welcome = await join(h, TG.amina);
    await press(h, TG.bek, welcome);
    expect(h.tg.answers.at(-1)).toEqual({ text: "Not your button. I'm watching.", alert: true });

    const h3 = await createHarness({ pick: nth(3) });
    const w3 = await join(h3, TG.amina);
    await press(h3, TG.amina, w3);
    await press(h3, TG.amina, w3);
    expect(h3.tg.answers.at(-1)?.text).toBe("You're in. Relax.");
  });

  it('uses variants of the /pending answers', async () => {
    const h = await createHarness({ pick: nth(2) });
    await h.send(privateText(TG.admin, '/pending'));
    expect(h.tg.lastTextTo(TG.admin.id)).toBe("Everyone's done. I'm almost disappointed.");

    const h3 = await createHarness({ pick: nth(3) });
    await h3.send(privateText(TG.stranger, '/pending'));
    expect(h3.tg.lastTextTo(TG.stranger.id)).toBe("Staff only. I don't make the rules. I just enforce them, smugly.");
    await h3.send(groupText(TG.stranger, GROUP_ID, '/help'));
  });
});
