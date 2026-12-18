import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { LinearIssue } from '../../src/linear/types';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { privateText } from '../helpers/telegram';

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
    expect(cards[0]!.text).toBe(`Rename to Upload all media to GDrive\nMove to In Progress\n\n${ISSUE}`);

    await h.press(TG.amina, cards[0]!, '✅ Do it');
    const updates = h.linear.mutations.filter((mutation) => mutation.method === 'updateIssue');
    expect(updates).toEqual([{ method: 'updateIssue', args: ['issue-OPS-12', { title: 'Upload all media to GDrive', stateId: 'ops-progress' }] }]);
  });

  it('accepts an update_issues item with only a title and still rejects an empty one', async () => {
    h.model.script(
      tool('update_issues', {
        items: [
          { identifier: 'OPS-12', title: 'Hall booked' },
          { identifier: 'OPS-13', state: 'done' },
        ],
      }),
      text('Done.'),
    );
    await h.send(privateText(TG.amina, 'change both'));
    expect(h.tg.cardsIn(TG.amina.id)).toHaveLength(1);

    h.model.script(tool('update_issues', { items: [{ identifier: 'OPS-12', title: 'x' }, { identifier: 'OPS-13' }] }), text('No card.'));
    await h.send(privateText(TG.bek, 'again'));
    const last = h.model.toolResults(h.model.requests.length - 1)[0]!;
    expect(last.is_error).toBe(true);
    expect(last.content as string).toContain('each item must give at least one of title, state, due_date, person, priority, add_labels or remove_labels');
  });
});

describe('labels', () => {
  it('creates an issue with labels resolved by name, ignoring case, and never creates a label', async () => {
    h.model.script(tool('create_issue', { team: 'OPS', title: 'Print posters', labels: ['high prio', 'DESIGN'] }), text('Done.'));
    await h.send(privateText(TG.amina, 'new issue'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    expect(card.text).toContain('Labels: High Prio, design');

    await h.press(TG.amina, card, '✅ Do it');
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

    await h.press(TG.amina, card, '✅ Do it');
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
    await h.press(TG.amina, card, '✅ Do it');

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
    await h.press(TG.amina, card, '✅ Do it');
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
    expect(body.truncated).toBe(true);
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

  it('still withholds an answer without it', async () => {
    h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text('Card is up.'));
    await h.send(privateText(TG.amina, 'move the date'));
    expect(h.tg.textsTo(TG.amina.id)).not.toContain('Card is up.');
  });
});
