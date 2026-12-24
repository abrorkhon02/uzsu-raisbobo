import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { LinearIssue } from '../../src/linear/types';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { privateText, confirmLabel } from '../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const ISSUE = 'Book the hall for the winter meetup OPS-12';

function labelOps12(): void {
  const issue = h.linear.issues.find((candidate) => candidate.identifier === 'OPS-12')!;
  issue.labels = ['Event', 'design'];
  issue.labelIds = ['label-event', 'label-design'];
}

describe('update_issue title', () => {
  it('shows the new title with the state on one card and sends both in one Linear update', async () => {
    h.model.script(tool('update_issue', { identifier: 'OPS-12', title: 'Upload all media to GDrive', state: 'in_progress' }), text('Done.'));
    await h.send(privateText(TG.amina, 'rename OPS-12 and start it'));
    const cards = h.tg.cardsIn(TG.amina.id);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.text).toBe(`Rename to Upload all media to GDrive\nMove to In Progress (was Todo)\n\n${ISSUE}`);

    await h.press(TG.amina, cards[0]!, confirmLabel(cards[0]!));
    const updates = h.linear.mutations.filter((mutation) => mutation.method === 'updateIssue');
    expect(updates).toEqual([{ method: 'updateIssue', args: ['issue-OPS-12', { title: 'Upload all media to GDrive', stateId: 'ops-progress' }] }]);
  });

  it('accepts a linear_batch step with only a title and still rejects an empty one', async () => {
    h.model.script(
      tool('linear_batch', {
        steps: [
          { action: 'update', identifier: 'OPS-12', title: 'Hall booked' },
          { action: 'update', identifier: 'OPS-13', state: 'done' },
        ],
      }),
      text('Done.'),
    );
    await h.send(privateText(TG.amina, 'change both'));
    expect(h.tg.cardsIn(TG.amina.id)).toHaveLength(1);

    h.model.script(tool('linear_batch', { steps: [{ action: 'update', identifier: 'OPS-12', title: 'x' }, { action: 'update', identifier: 'OPS-13' }] }), text('No card.'));
    await h.send(privateText(TG.bek, 'again'));
    const last = h.model.toolResults(h.model.requests.length - 1)[0]!;
    expect(last.is_error).toBe(true);
    expect(last.content as string).toContain('each update step must give at least one of title, state, due_date, person, priority, add_labels or remove_labels');
  });
});

describe('labels', () => {
  it('creates an issue with labels resolved by name, ignoring case, and never creates a label', async () => {
    h.model.script(tool('create_issue', { team: 'OPS', title: 'Print posters', labels: ['high prio', 'DESIGN'] }), text('Done.'));
    await h.send(privateText(TG.amina, 'new issue'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    expect(card.text).toContain('Labels: High Prio, design');

    await h.press(TG.amina, card, confirmLabel(card));
    const created = h.linear.mutations.filter((mutation) => mutation.method === 'createIssue');
    expect(created).toHaveLength(1);
    expect(created[0]!.args[0]).toMatchObject({ teamId: 'team-ops', labelIds: ['label-high-prio', 'label-design'] });
  });

  it('refuses an unknown label with the available names and posts no card', async () => {
    h.model.script(tool('create_issue', { team: 'OPS', title: 'Print posters', labels: ['Nonsense'] }), text('No card.'));
    await h.send(privateText(TG.amina, 'new issue'));

    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    const error = h.model.toolResults(1)[0]!;
    expect(error.is_error).toBe(true);
    expect(error.content as string).toContain('High Prio');
    expect(error.content as string).toContain('Event');
    expect(error.content as string).toContain('design');
    expect(h.linear.mutations).toEqual([]);
  });

  it('adds and removes labels against the ones the issue has', async () => {
    labelOps12();
    h.model.script(tool('update_issue', { identifier: 'OPS-12', add_labels: ['high prio'], remove_labels: ['EVENT'] }), text('Done.'));
    await h.send(privateText(TG.amina, 'relabel'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    expect(card.text).toBe(`Add label High Prio\nRemove label Event\n\n${ISSUE}`);

    await h.press(TG.amina, card, confirmLabel(card));
    const updates = h.linear.mutations.filter((mutation) => mutation.method === 'updateIssue');
    expect(updates).toEqual([{ method: 'updateIssue', args: ['issue-OPS-12', { addedLabelIds: ['label-high-prio'], removedLabelIds: ['label-event'] }] }]);
  });
});

describe('label delta', () => {
  it('keeps a label added in Linear between the card and the press', async () => {
    labelOps12();
    h.model.script(tool('update_issue', { identifier: 'OPS-12', add_labels: ['high prio'], remove_labels: ['EVENT'] }), text('Done.'));
    await h.send(privateText(TG.amina, 'relabel'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;

    const issue = h.linear.issues.find((candidate) => candidate.identifier === 'OPS-12')!;
    issue.labelIds = [...(issue.labelIds ?? []), 'label-bug'];
    issue.labels = [...(issue.labels ?? []), 'Bug'];
    await h.press(TG.amina, card, confirmLabel(card));

    expect(new Set(issue.labelIds)).toEqual(new Set(['label-design', 'label-bug', 'label-high-prio']));
  });

  it('drops a removal of a label the issue does not carry', async () => {
    labelOps12();
    const issue = h.linear.issues.find((candidate) => candidate.identifier === 'OPS-12')!;
    issue.labels = ['design'];
    issue.labelIds = ['label-design'];
    h.model.script(tool('update_issue', { identifier: 'OPS-12', add_labels: ['high prio'], remove_labels: ['Event'] }), text('Done.'));
    await h.send(privateText(TG.amina, 'relabel'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    expect(card.text).toBe(`Add label High Prio\n\n${ISSUE}`);
    await h.press(TG.amina, card, confirmLabel(card));
    const updates = h.linear.mutations.filter((mutation) => mutation.method === 'updateIssue');
    expect(updates).toEqual([{ method: 'updateIssue', args: ['issue-OPS-12', { addedLabelIds: ['label-high-prio'] }] }]);
  });
});

describe('list_issues', () => {
  it('returns up to 100 issues, each with its labels', async () => {
    labelOps12();
    const template = h.linear.issues[0]!;
    for (let n = 200; n < 330; n += 1) {
      const extra: LinearIssue = { ...template, id: `issue-OPS-${n}`, identifier: `OPS-${n}`, title: `Extra ${n}`, url: `https://linear.app/example/issue/OPS-${n}` };
      delete extra.labels;
      delete extra.labelIds;
      h.linear.issues.push(extra);
    }
    h.model.script(tool('list_issues', { state: 'all' }), text('Listed.'));
    await h.send(privateText(TG.amina, 'list everything'));

    const body = JSON.parse(h.model.toolResults(1)[0]!.content as string) as { issues: { identifier: string; labels: string[] }[]; truncated: boolean };
    expect(body.issues).toHaveLength(100);
    expect(body.truncated).toBe(false);
    expect(body.issues.find((issue) => issue.identifier === 'OPS-12')!.labels).toEqual(['Event', 'design']);
  });
});

describe('Not done lines', () => {
  it('sends only the Not done line after a posted card', async () => {
    h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text('Done.\nNot done: the description, no tool can edit it.'));
    await h.send(privateText(TG.amina, 'move the date and rewrite the description'));

    expect(h.tg.textsTo(TG.amina.id)).toContain('Not done: the description, no tool can edit it.');
    expect(h.tg.textsTo(TG.amina.id)).not.toContain('Done.');
  });

  it('sends a bold Not done line alone', async () => {
    h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text('**Not done:** the description, no tool can edit it.'));
    await h.send(privateText(TG.amina, 'move the date and rewrite the description'));
    expect(h.tg.textsTo(TG.amina.id)).toContain('Not done: the description, no tool can edit it.');
  });

  it.each([
    ['**Not done**: the description.', 'Not done: the description.'],
    ['__Not done__: the description.', '_Not done_: the description.'],
    ['- Not done: the description.', '• Not done: the description.'],
    ['- **Not done**: the description.', '• Not done: the description.'],
  ])('sends %s alone', async (line, sent) => {
    h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text(line));
    await h.send(privateText(TG.amina, 'move the date and rewrite the description'));
    expect(h.tg.textsTo(TG.amina.id).at(-1)).toBe(sent);
  });

  it('sends only the bold Not done line when the rest is a short note', async () => {
    h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text('Done.\n**Not done:** the description, no tool can edit it.'));
    await h.send(privateText(TG.amina, 'move the date and rewrite the description'));
    expect(h.tg.textsTo(TG.amina.id)).toContain('Not done: the description, no tool can edit it.');
    expect(h.tg.textsTo(TG.amina.id)).not.toContain('Done.');
  });

  it('sends the full text when the rest asks a question', async () => {
    h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text('What time tomorrow?\nNot done: the description, no tool can edit it.'));
    await h.send(privateText(TG.amina, 'move the date and rewrite the description'));
    expect(h.tg.textsTo(TG.amina.id)).toContain('What time tomorrow?\nNot done: the description, no tool can edit it.');
  });

  it('still withholds an answer without it', async () => {
    h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text('Card is up.'));
    await h.send(privateText(TG.amina, 'move the date'));
    expect(h.tg.textsTo(TG.amina.id)).not.toContain('Card is up.');
  });
});

describe('rename and label change', () => {
  it('says what changed on the done line and in the Linear log comment', async () => {
    labelOps12();
    h.model.script(tool('update_issue', { identifier: 'OPS-12', title: 'Hall booked', add_labels: ['high prio'], remove_labels: ['EVENT'] }), text('Done.'));
    await h.send(privateText(TG.amina, 'rename and relabel'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    await h.press(TG.amina, card, confirmLabel(card));

    const comment = h.linear.mutations.find((mutation) => mutation.method === 'addComment')!;
    expect(comment.args[1]).toBe(
      'Log: Amina asked to rename the issue from "Book the hall for the winter meetup" to "Hall booked", add the label High Prio and remove the label Event. Done.',
    );
    const done = h.tg.message(TG.amina.id, card.messageId).text;
    expect(done).toContain('OPS-12 renamed to Hall booked.');
    expect(done).toContain('OPS-12 labelled High Prio.');
    expect(done).toContain('Removed Event from OPS-12.');
  });
});

describe('label rules', () => {
  it('refuses the same label in add and remove', async () => {
    labelOps12();
    h.model.script(tool('update_issue', { identifier: 'OPS-12', add_labels: ['event'], remove_labels: ['Event'] }), text('No card.'));
    await h.send(privateText(TG.amina, 'relabel'));
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(h.model.toolResults(1)[0]).toMatchObject({ is_error: true });
  });

  it('skips an added label the issue already has and refuses when nothing would change', async () => {
    labelOps12();
    h.model.script(tool('update_issue', { identifier: 'OPS-12', add_labels: ['event'] }), text('No card.'));
    await h.send(privateText(TG.amina, 'relabel'));
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(h.model.toolResults(1)[0]!.content as string).toContain('nothing would change');
  });

  it('lists the unknown-label choices sorted', async () => {
    h.model.script(tool('create_issue', { team: 'OPS', title: 'Print posters', labels: ['Nonsense'] }), text('No card.'));
    await h.send(privateText(TG.amina, 'new issue'));
    const message = h.model.toolResults(1)[0]!.content as string;
    expect(message.indexOf('design')).toBeLessThan(message.indexOf('Event'));
    expect(message.indexOf('Event')).toBeLessThan(message.indexOf('High Prio'));
  });
});

describe('limits', () => {
  it('reports total as null when the scan cap was hit', async () => {
    const template = h.linear.issues[0]!;
    for (let n = 1000; n < 1520; n += 1) {
      h.linear.issues.push({ ...template, id: `issue-OPS-${n}`, identifier: `OPS-${n}`, title: `Extra ${n}`, url: `https://linear.app/example/issue/OPS-${n}` });
    }
    h.model.script(tool('list_issues', { state: 'all', team: 'OPS' }), text('Listed.'));
    await h.send(privateText(TG.amina, 'list everything'));

    const body = JSON.parse(h.model.toolResults(1)[0]!.content as string) as { issues: unknown[]; total: number | null; truncated: boolean };
    expect(body).toMatchObject({ total: null, truncated: true });
    expect(body.issues).toHaveLength(100);
  });

  it('shows a linear_batch card too long for one Telegram message page by page, every step once', async () => {
    const template = h.linear.issues[0]!;
    const steps = Array.from({ length: 10 }, (_, n) => {
      const identifier = `OPS-${2000 + n}`;
      h.linear.issues.push({ ...template, id: `issue-${identifier}`, identifier, title: 'y'.repeat(190), url: `https://linear.app/example/issue/${identifier}` });
      return { action: 'update', identifier, title: 'x'.repeat(199) + n, state: 'in_progress', due_date: '2026-12-31', priority: 'urgent', person: 'bek', add_labels: ['high prio'], remove_labels: ['EVENT'] };
    });
    h.model.script(tool('linear_batch', { steps }), text('No card.'));
    await h.send(privateText(TG.amina, 'rename all'));

    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    expect(card.text.split('\n')[0]).toBe('10 Linear changes · page 1 of 2');
    expect(card.text.length).toBeLessThanOrEqual(4096);
    await h.press(TG.amina, card, 'Next ›');
    const second = h.tg.message(TG.amina.id, card.messageId);
    expect(second.text.split('\n')[0]).toBe('10 Linear changes · page 2 of 2');
    expect(second.text.endsWith('Priority: Urgent')).toBe(true);
    expect(second.text).toContain(`10. Change OPS-2009 ${'y'.repeat(119)}…\nRename to`);
  });
});
