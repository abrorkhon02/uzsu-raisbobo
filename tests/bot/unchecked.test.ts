import { describe, expect, it } from 'vitest';
import { createHarness, TG, type Harness } from '../helpers/harness';
import { text, tool } from '../helpers/fakeModel';
import { privateText } from '../helpers/telegram';

const STALE = 'The meeting tomorrow (id df367f52) still has no invitees.';

function lastText(h: Harness): string {
  return h.tg.textsTo(TG.amina.id).at(-1)!;
}

describe('answers that claim something nobody looked up', () => {
  it('sends a claim about a meeting back once, and the person sees only the looked-up answer', async () => {
    const h = await createHarness();
    h.model.script(text(STALE), tool('list_teams', {}), text('Four people are invited.'));

    await h.send(privateText(TG.amina, 'gj'));

    expect(h.model.requests).toHaveLength(3);
    expect(lastText(h)).toContain('Four people are invited.');
    expect(h.tg.textsTo(TG.amina.id).join()).not.toContain('no invitees');
  });

  it.each(['I checked again just now, all good.', 'Ich habe das gerade geprüft.', 'Я только что проверил.', 'UKOPER-12 is with Dana.'])('sends back "%s" when no tool ran', async (claim) => {
    const h = await createHarness();
    h.model.script(text(claim), text('Glad it helped.'));

    await h.send(privateText(TG.amina, 'gj'));

    expect(lastText(h)).toContain('Glad it helped.');
  });

  it('asks only once', async () => {
    const h = await createHarness();
    h.model.script(text(STALE), text(STALE));

    await h.send(privateText(TG.amina, 'gj'));

    expect(h.model.requests).toHaveLength(2);
  });

  it('lets a plain answer, an answer after a lookup and an id the person wrote through', async () => {
    const h = await createHarness();
    h.model.script(text('Glad it helped.'), tool('list_teams', {}), text(STALE), text('UKOPER-12 is a Linear key.'));

    await h.send(privateText(TG.amina, 'gj'));
    await h.send(privateText(TG.amina, 'check the meeting'));
    await h.send(privateText(TG.amina, 'what kind of thing is UKOPER-12'));

    expect(h.model.requests).toHaveLength(4);
  });
});
