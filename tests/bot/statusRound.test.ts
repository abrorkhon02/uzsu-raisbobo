import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import type { LinearIssue, LinearState, LinearTeam, LinearUser } from '../../src/linear/types';
import type { Position, PositionSource, PositionTeam } from '../../src/positions/types';
import { STATUS_REPLY_BLOCK } from '../../src/statusRoundRules';
import { STATUS_ASK_FOOTER } from '../../src/statusRound';
import { MEMBER_TOOL_REFUSAL, STATUS_ROUND_ONCE_REFUSAL, STATUS_ROUND_TURN_REFUSAL } from '../../src/tools/runner';
import { FakeLinear, USERS } from '../helpers/fakeLinear';
import { WorkspaceLinearClient } from '../../src/linear/workspaces';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import type { MemoryStore } from '../helpers/memoryStore';
import { BOT_MENTION, groupChat, groupText, privateText, replyToBotInTopic, topicCreated, topicEdited, topicText } from '../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const OPS_TOPIC = 11;
const INFOCOM_TOPIC = 12;
const ASK_TOPIC = 20;
const anyNumber = expect.any(Number) as unknown as number;

interface RoundResult {
  asked: { name: string; topic: string; threadId: number; messageId: number; issues: string[] }[];
  skipped: { identifier: string; assignee: string | null; reason: string }[];
  truncated?: string;
  error?: string;
}

function lastToolResult(target: Harness): { content: string; is_error?: boolean } {
  return target.model.toolResults(target.model.requests.length - 1)[0] as { content: string; is_error?: boolean };
}

function textBlocks(request: (typeof h.model.requests)[number]): string[] {
  const first = request.messages[0];
  if (!first || typeof first.content === 'string') return [];
  return (first.content as { type: string; text?: string }[]).flatMap((block) => (block.type === 'text' && block.text !== undefined ? [block.text] : []));
}

async function addRegister(
  target: Harness,
  over: {
    name: string;
    telegramId?: number;
    telegramUsername?: string;
    email?: string;
    linearId?: string;
    team?: string;
  },
): Promise<void> {
  await target.rawStore.insertRegisterPerson({
    name: over.name,
    ...(over.telegramId === undefined ? {} : { telegramId: over.telegramId }),
    ...(over.telegramUsername === undefined ? {} : { telegramUsername: over.telegramUsername }),
    ...(over.email === undefined ? {} : { email: over.email }),
    ...(over.linearId === undefined ? {} : { linearId: over.linearId }),
    ...(over.team === undefined ? {} : { team: over.team }),
    source: 'card',
    now: target.now.value,
  });
}

/** Amina (Operations, through a structure role) has OPS-12 and OPS-13; Bek (InfoCom, from the register) has IT-7. */
async function setupTwoTeams(target: Harness): Promise<void> {
  await addRegister(target, { name: 'Amina', telegramId: TG.amina.id, telegramUsername: 'aminak', email: 'amina@uzsu.example', linearId: 'lu-amina' });
  await addRegister(target, { name: 'Bek', telegramId: TG.bek.id, telegramUsername: 'bekzod_n', email: 'bek@uzsu.example', linearId: 'lu-bek', team: 'InfoCom' });
  await target.rawStore.replaceStructureRoles(
    'DE',
    [{ name: 'Amina', branch: 'DE', team: 'operations', role: 'Head of Operations', level: 'head-of-office', toConfirm: false }],
    target.now.value,
    target.now.value,
  );
  target.linear.issues[0]!.description = 'Ask the university first. Then book the room.';
  const tea = target.linear.issues[1]!;
  tea.assigneeId = 'lu-amina';
  tea.assigneeName = 'Amina K.';
  tea.assigneeEmail = 'amina@uzsu.example';
  const domain = target.linear.issues[3]!;
  domain.assigneeId = 'lu-bek';
  domain.assigneeName = 'Bek N.';
  domain.assigneeEmail = 'bek@uzsu.example';
  domain.description = 'Domain renewal notice. Renew before it lapses.';
  await target.send(topicCreated(TG.amina, GROUP_ID, OPS_TOPIC, 'Operations'));
  await target.send(topicCreated(TG.amina, GROUP_ID, INFOCOM_TOPIC, 'InfoCom'));
}

function addOpsIssue(
  target: Harness,
  identifier: string,
  title: string,
  assignee: { id: string; name: string; email: string } | null,
  description: string | null = null,
): void {
  const team = target.linear.teams[0]!;
  const state = target.linear.states['team-ops']!.find((candidate) => candidate.id === 'ops-todo')!;
  target.linear.issues.push({
    id: `issue-${identifier}`,
    identifier,
    title,
    url: `https://linear.app/example/issue/${identifier}`,
    dueDate: '2026-11-25',
    updatedAt: '2026-11-01T10:00:00.000Z',
    team,
    state,
    assigneeId: assignee?.id ?? null,
    assigneeName: assignee?.name ?? null,
    assigneeEmail: assignee?.email ?? null,
    description,
  });
}

async function runRound(target: Harness, input: unknown, threadId = ASK_TOPIC): Promise<RoundResult> {
  target.model.script(tool('status_round', input), text('Asked.'));
  await target.send(topicText(TG.amina, GROUP_ID, threadId, `${BOT_MENTION} ask for status`));
  return JSON.parse(String(lastToolResult(target).content)) as RoundResult;
}

describe('forum topic names', () => {
  it('learns names from forum_topic_created, forum_topic_edited and reply_to_message.forum_topic_created, and keeps General', async () => {
    h = await createHarness();
    await h.send(topicCreated(TG.amina, GROUP_ID, 5, 'Operations'));
    await h.send(
      groupText(TG.amina, GROUP_ID, 'hello', {
        message_thread_id: 7,
        is_topic_message: true,
        reply_to_message: {
          message_id: 44,
          date: 0,
          chat: groupChat(GROUP_ID),
          from: TG.amina,
          message_thread_id: 7,
          is_topic_message: true,
          forum_topic_created: { name: 'InfoCom', icon_color: 0x6fb9f0 },
        },
      }),
    );
    await h.send(topicEdited(TG.bek, GROUP_ID, 5, 'Operations Team'));
    await h.send(groupText(TG.amina, GROUP_ID, 'general chat'));

    const topics = await h.rawStore.listForumTopics(GROUP_ID);
    expect(topics.map((topic) => [topic.threadId, topic.name])).toEqual([
      [1, 'General'],
      [5, 'Operations Team'],
      [7, 'InfoCom'],
    ]);
  });
});

/** A confirmed executive position in Germany, stored as a decision or the start would leave it. */
async function executiveOf(target: Harness, userId: number, team: PositionTeam, source: PositionSource): Promise<void> {
  const undecided = { claimedBy: null, claimedAt: null, decidedBy: null, since: null, endedBy: null, endedAt: null, endedWhy: null, adjusts: null, title: null };
  const position: Position = { ...undecided, id: randomUUID(), userId, country: 'DE', team, rank: 'executive', state: 'confirmed', source, decidedAt: target.now.value, ...(source === 'claim' ? { claimedBy: userId, claimedAt: target.now.value, decidedBy: TG.amina.id, since: '2026-01-01' as const } : {}) };
  await target.app.positions.locked([userId], (positions) => positions.add(position));
}

describe('status_round', () => {
  it('after list_issues asks on a card and sends nothing before the press', async () => {
    await setupTwoTeams(h);
    h.model.script(tool('list_issues', {}), tool('status_round', { issues: ['OPS-12'] }), text('Confirm the card.'));
    await h.send(topicText(TG.amina, GROUP_ID, ASK_TOPIC, `${BOT_MENTION} ask for status`));

    expect(h.tg.messagesIn(GROUP_ID, OPS_TOPIC)).toEqual([]);
    const card = h.tg.cardsIn(GROUP_ID).at(-1)!;
    expect(card.text).toBe('Ask for a status?\n\nOPS-12 Book the hall for the winter meetup\nEach assignee is asked in the topic of their team.');

    await h.press(TG.amina, card, '✅ Do it');

    expect(h.tg.messagesIn(GROUP_ID, OPS_TOPIC)).toHaveLength(1);
    expect(h.tg.message(GROUP_ID, card.messageId).text).toContain('✅ Status asked.');
  });

  it('asks in the team of a confirmed claim, and a position read in from the files moves nobody the Structure page places', async () => {
    await setupTwoTeams(h);
    // The register calls Bek InfoCom, the Structure page calls Amina Operations.
    await executiveOf(h, TG.bek.id, 'operations', 'claim');
    // Amina is on the exec list, so a position from the files counts for them.
    await executiveOf(h, TG.amina.id, 'infocom', 'files');

    const result = await runRound(h, { issues: ['OPS-12', 'IT-7'] });

    expect(result.asked.map(({ name, topic }) => `${name} ${topic}`)).toEqual(['Amina Operations', 'Bek Operations']);
  });

  it('by card says who was not asked, on the card', async () => {
    await setupTwoTeams(h);
    addOpsIssue(h, 'OPS-19', 'Nobody has it', null);
    h.model.script(tool('list_issues', {}), tool('status_round', { issues: ['OPS-12', 'OPS-19'] }), text('Confirm the card.'));
    await h.send(topicText(TG.amina, GROUP_ID, ASK_TOPIC, `${BOT_MENTION} ask for status`));
    const card = h.tg.cardsIn(GROUP_ID).at(-1)!;

    await h.press(TG.amina, card, '✅ Do it');

    expect(h.tg.message(GROUP_ID, card.messageId).text).toContain('✅ Status asked.\nNot asked: OPS-19 (unassigned).');
  });

  it('posts one plain ask per assignee in their team topic, with links, titles and one description line each', async () => {
    await setupTwoTeams(h);
    const result = await runRound(h, { issues: ['OPS-12', 'OPS-13', 'IT-7'] });

    expect(result.skipped).toEqual([]);
    expect(result.asked).toEqual([
      { name: 'Amina', topic: 'Operations', threadId: OPS_TOPIC, messageId: anyNumber, issues: ['OPS-12', 'OPS-13'] },
      { name: 'Bek', topic: 'InfoCom', threadId: INFOCOM_TOPIC, messageId: anyNumber, issues: ['IT-7'] },
    ]);

    const opsMessages = h.tg.messagesIn(GROUP_ID, OPS_TOPIC);
    expect(opsMessages).toHaveLength(1);
    const opsId = opsMessages[0]!.messageId!;
    expect(opsId).toBe(result.asked[0]!.messageId);
    const opsHtml = String(opsMessages[0]!.payload.text);
    expect(opsHtml).toContain('<a href="https://linear.app/example/issue/OPS-12">OPS-12</a>');
    expect(opsHtml).toContain('<a href="https://linear.app/example/issue/OPS-13">OPS-13</a>');
    expect(opsHtml).toContain(`<a href="tg://user?id=${TG.amina.id}">Amina</a>, quick status check`);
    expect(opsHtml).not.toContain('@aminak');
    expect(opsHtml).not.toContain('details');
    expect(opsHtml).not.toContain('blockquote');
    expect(h.tg.message(GROUP_ID, opsId).text).toBe(
      [
        'Amina, quick status check on your tasks:',
        '',
        '• OPS-12 Book the hall for the winter meetup',
        'Ask the university first.',
        '',
        '• OPS-13 Order tea for the meetup',
        '',
        STATUS_ASK_FOOTER,
      ].join('\n'),
    );

    const infoMessages = h.tg.messagesIn(GROUP_ID, INFOCOM_TOPIC);
    expect(infoMessages).toHaveLength(1);
    const infoId = infoMessages[0]!.messageId!;
    expect(infoId).toBe(result.asked[1]!.messageId);
    const infoHtml = String(infoMessages[0]!.payload.text);
    expect(infoHtml).toContain('<a href="https://linear.app/example/issue/IT-7">IT-7</a>');
    expect(infoHtml).toContain(`<a href="tg://user?id=${TG.bek.id}">Bek</a>, quick status check`);
    expect(infoHtml).not.toContain('@bekzod_n');
    expect(infoHtml).not.toContain('details');
    expect(infoHtml).not.toContain('blockquote');
    expect(h.tg.message(GROUP_ID, infoId).text).toBe(
      [
        'Bek, quick status check on your tasks:',
        '',
        '• IT-7 Renew the domain',
        'Domain renewal notice.',
        '',
        STATUS_ASK_FOOTER,
      ].join('\n'),
    );

    const asks = await h.rawStore.listStatusAsksSince(GROUP_ID, new Date(0));
    expect(asks.map((ask) => [ask.personTelegramId, ask.threadId, ask.issueIdentifiers, ask.messageId])).toEqual([
      [TG.amina.id, OPS_TOPIC, ['OPS-12', 'OPS-13'], opsId],
      [TG.bek.id, INFOCOM_TOPIC, ['IT-7'], infoId],
    ]);
    expect(asks.every((ask) => ask.answeredAt === null && ask.askedByTelegramId === TG.amina.id)).toBe(true);
  });

  it('skips unassigned issues and assignees without a Telegram handle, reports them, and falls back to the topic asked in', async () => {
    await addRegister(h, { name: 'Amina', telegramId: TG.amina.id, telegramUsername: 'aminak', linearId: 'lu-amina', team: 'Strategy' });
    await addRegister(h, { name: 'No Handle', email: 'nohandle@uzsu.example', linearId: 'lu-nohandle' });
    addOpsIssue(h, 'OPS-15', 'Scan the old letters', { id: 'lu-nohandle', name: 'No Handle Linear', email: 'nohandle@uzsu.example' });
    // Nobody but Olim says that this address is theirs: they are not asked about a task of its account.
    await addRegister(h, { name: 'Olim', telegramId: 88002, telegramUsername: 'olim_t', email: 'claimed@uzsu.example' });
    const claimed = (await h.rawStore.findRegisterPersonByContact({ telegramId: 88002 }))!;
    if (usingPrisma()) await testPrisma().registerPerson.update({ where: { id: claimed.id }, data: { emailBy: 88002n } });
    else (h.rawStore as MemoryStore).register.set(claimed.id, { ...claimed, emailBy: 88002 });
    addOpsIssue(h, 'OPS-16', 'Order the chairs', { id: 'lu-claimed', name: 'Claimed Linear', email: 'claimed@uzsu.example' });
    const unassigned = h.linear.issues.find((issue) => issue.identifier === 'IT-7')!;
    unassigned.assigneeId = null;
    unassigned.assigneeName = null;
    unassigned.assigneeEmail = null;

    const result = await runRound(h, { issues: ['OPS-12', 'OPS-15', 'OPS-16', 'IT-7'] }, 30);

    expect(result.asked).toEqual([
      { name: 'Amina', topic: 'topic 30', threadId: 30, messageId: anyNumber, issues: ['OPS-12'] },
    ]);
    expect(result.skipped).toEqual([
      { identifier: 'OPS-15', assignee: 'No Handle Linear', reason: 'no Telegram handle in the register' },
      { identifier: 'OPS-16', assignee: 'Claimed Linear', reason: 'no Telegram handle in the register' },
      { identifier: 'IT-7', assignee: null, reason: 'unassigned' },
    ]);
    const askId = result.asked[0]!.messageId;
    expect(h.tg.message(GROUP_ID, askId).threadId).toBe(30);
    const stored = await h.rawStore.listStatusAsksSince(GROUP_ID, new Date(0));
    expect(stored.map((ask) => [ask.personTelegramId, ask.threadId, ask.issueIdentifiers])).toEqual([[TG.amina.id, 30, ['OPS-12']]]);
  });

  it('resolves a filter through the Linear issue list and keeps only the chosen states', async () => {
    await setupTwoTeams(h);
    const result = await runRound(h, { filter: { team: 'OPS', states: ['done'] } });

    expect(result.asked.map((entry) => [entry.name, entry.issues, entry.topic])).toEqual([['Amina', ['OPS-14'], 'Operations']]);
    const message = h.tg.message(GROUP_ID, result.asked[0]!.messageId);
    expect(message.text).toContain('OPS-14 Archive old photos');
    expect(message.text).not.toContain('OPS-12');
    expect(message.text).not.toContain('OPS-13');
  });

  it('names the round that was sent when the model fails after it, and not the earlier answer that asked for a press', async () => {
    await setupTwoTeams(h);
    h.model.script(text('Nobody was asked. Confirm the card.'), tool('status_round', { issues: ['OPS-12', 'OPS-13'] }), new Error('boom'));

    await h.send(topicText(TG.amina, GROUP_ID, ASK_TOPIC, `${BOT_MENTION} ask for status`));

    const texts = h.tg.textsTo(GROUP_ID);
    expect(texts).toHaveLength(2);
    expect(texts[0]).toContain('OPS-12');
    expect(texts[1]).toBe('Already done: the status round was sent, 1 message.\n⚠️ The rest did not work, and it is my fault.');
  });

  it('refuses a call with neither issues nor a filter', async () => {
    h.model.script(tool('status_round', {}), text('Nothing sent.'));
    await h.send(topicText(TG.amina, GROUP_ID, ASK_TOPIC, `${BOT_MENTION} ask`));
    const result = lastToolResult(h);
    expect(result.is_error).toBe(true);
    expect(result.content).toContain('give either issues or filter');
  });
});

describe('reply to a status ask', () => {
  it('turns a reply moving two issues into exactly one linear_batch card for the replier and marks the ask answered', async () => {
    await setupTwoTeams(h);
    const round = await runRound(h, { issues: ['OPS-12', 'OPS-13'] });
    const askId = round.asked[0]!.messageId;
    const before = h.model.requests.length;
    h.model.script(
      tool('linear_batch', {
        steps: [
          { action: 'update', identifier: 'OPS-12', state: 'done' },
          { action: 'update', identifier: 'OPS-13', state: 'in_review', due_date: '2026-11-13' },
        ],
      }),
      text('Card is waiting.'),
    );
    await h.send(replyToBotInTopic(TG.amina, GROUP_ID, OPS_TOPIC, askId, 'OPS-12 is done. OPS-13 is in review and moves to Friday.'));

    const statusBlock = textBlocks(h.model.requests[before]!).find((block) => block.startsWith(STATUS_REPLY_BLOCK));
    expect(statusBlock).toBeDefined();
    expect(statusBlock).toContain('Asked person: Amina.');
    expect(statusBlock).toContain('Replier now: Amina (the asked person).');
    expect(statusBlock).toContain('Asked issues: OPS-12, OPS-13.');
    expect(statusBlock).toContain('- OPS-12 Book the hall for the winter meetup: state Todo, due 2026-11-20, assignee Amina, url https://linear.app/example/issue/OPS-12');
    expect(statusBlock).toContain('- OPS-13 Order tea for the meetup: state In Progress, due 2026-11-10, assignee Amina, url https://linear.app/example/issue/OPS-13');

    const cards = h.tg.cardsIn(GROUP_ID);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.threadId).toBe(OPS_TOPIC);
    expect(cards[0]!.text).toBe(
      [
        '2 Linear changes',
        '1. Change OPS-12 Book the hall for the winter meetup',
        'Move to Done (was Todo)',
        '2. Change OPS-13 Order tea for the meetup',
        'Move to In Review (was In Progress) · Move due date to 13 Nov (was 10 Nov)',
      ].join('\n'),
    );
    expect(cards[0]!.buttons.map((button) => button.text)).toEqual(['✅ Do 2', 'Cancel']);

    const asks = await h.rawStore.listStatusAsksSince(GROUP_ID, new Date(0));
    expect(asks[0]!.answeredAt).not.toBeNull();
  });

  it('does not mark the ask answered when someone else replies, and says who is replying', async () => {
    await setupTwoTeams(h);
    const round = await runRound(h, { issues: ['OPS-12'] });
    const askId = round.asked[0]!.messageId;
    const before = h.model.requests.length;
    h.model.script(text('Noted.'));
    await h.send(replyToBotInTopic(TG.bek, GROUP_ID, OPS_TOPIC, askId, 'Amina is finishing OPS-12 today.'));

    const statusBlock = textBlocks(h.model.requests[before]!).find((block) => block.startsWith(STATUS_REPLY_BLOCK));
    expect(statusBlock).toContain('Asked person: Amina.');
    expect(statusBlock).toContain('Replier now: Bek (not the asked person).');
    const asks = await h.rawStore.listStatusAsksSince(GROUP_ID, new Date(0));
    expect(asks[0]!.answeredAt).toBeNull();
  });

  it('carries the ask context when replying to a later Rais message in the same topic', async () => {
    await setupTwoTeams(h);
    const round = await runRound(h, { issues: ['OPS-12'] });
    const askId = round.asked[0]!.messageId;
    h.model.script(text('You are welcome.'));
    await h.send(topicText(TG.amina, GROUP_ID, OPS_TOPIC, `${BOT_MENTION} thanks`));
    const laterMessageId = h.tg.latestIn(GROUP_ID, OPS_TOPIC).messageId;
    expect(laterMessageId).not.toBe(askId);

    const before = h.model.requests.length;
    h.model.script(text('Noted.'));
    await h.send(replyToBotInTopic(TG.amina, GROUP_ID, OPS_TOPIC, laterMessageId, 'OPS-12 is done.'));

    const statusBlock = textBlocks(h.model.requests[before]!).find((block) => block.startsWith(STATUS_REPLY_BLOCK));
    expect(statusBlock).toContain('Asked person: Amina.');
    expect(statusBlock).toContain('Replier now: Amina (the asked person).');
    expect(statusBlock).toContain('Asked issues: OPS-12.');
    // A reply of the asked person to a later Rais message answers the ask too.
    const asks = await h.rawStore.listStatusAsksSince(GROUP_ID, new Date(0));
    expect(asks[0]!.answeredAt).toEqual(h.now.value);
  });
});

describe('status_round_report', () => {
  it('lists every person asked with whether they answered and their issues', async () => {
    await setupTwoTeams(h);
    const round = await runRound(h, { issues: ['OPS-12', 'IT-7'] });
    const aminaAsk = round.asked.find((entry) => entry.name === 'Amina')!.messageId;

    h.model.script(text('Noted.'));
    await h.send(replyToBotInTopic(TG.amina, GROUP_ID, OPS_TOPIC, aminaAsk, 'OPS-12 is done.'));

    h.model.script(tool('status_round_report', {}), text('Bek has not answered yet.'));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} who has not answered?`));
    const result = JSON.parse(String(lastToolResult(h).content)) as {
      asks: { name: string; answered: boolean; answered_at: string | null; topic: string; issues: string[] }[];
      unanswered: { name: string; issues: string[] }[];
    };

    expect(result.asks.map((entry) => [entry.name, entry.answered, entry.topic, entry.issues])).toEqual([
      ['Amina', true, 'Operations', ['OPS-12']],
      ['Bek', false, 'InfoCom', ['IT-7']],
    ]);
    expect(result.asks[0]!.answered_at).toEqual(expect.any(String));
    expect(result.asks[1]!.answered_at).toBeNull();
    expect(result.unanswered).toEqual([{ name: 'Bek', issues: ['IT-7'] }]);
  });
});

const OFFICER = TG.member;
const OFFICER_USER: LinearUser = { id: 'lu-olim', name: 'Olim Linear', email: 'olim@uzsu.example' };

function officerRegister(): AccessRegister {
  return {
    on: true,
    groups: [{ key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' }],
    exec: [TG.amina.id, TG.bek.id],
    brief: [],
    mail: new Map(),
    owner: TG.amina.id,
    members: { dailyRequests: 200, maxAnswerTokens: 400 },
  };
}

async function officerHarness(): Promise<{ target: Harness; linear: FakeLinear }> {
  const linear = new FakeLinear({
    users: [...USERS, OFFICER_USER],
    members: { 'team-ops': ['lu-amina', 'lu-olim'], 'team-it': ['lu-bek', 'lu-bot'] },
  });
  const target = await createHarness({ register: officerRegister(), linearClient: linear });
  await target.rawStore.insertRegisterPerson({ name: 'Olim', telegramId: OFFICER.id, linearId: OFFICER_USER.id, source: 'card', now: target.now.value });
  await target.rawStore.insertRegisterPerson({ name: 'Amina', telegramId: TG.amina.id, telegramUsername: 'aminak', linearId: 'lu-amina', team: 'Operations', source: 'card', now: target.now.value });
  await target.send(topicCreated(TG.amina, GROUP_ID, OPS_TOPIC, 'Operations'));
  return { target, linear };
}

async function askOfficer(target: Harness, input: unknown): Promise<{ content: string; is_error?: boolean }> {
  target.model.script(tool('status_round', input), text('Done.'));
  await target.send(topicText(OFFICER, GROUP_ID, ASK_TOPIC, `${BOT_MENTION} ask for status`));
  return lastToolResult(target);
}

describe('status round access', () => {
  it('refuses an officer issues and teams outside their own teams, and lets them ask their own team', async () => {
    const { target } = await officerHarness();
    const outside = await askOfficer(target, { issues: ['IT-7'] });
    expect(outside.is_error).toBe(true);
    expect(outside.content).toBe(JSON.stringify({ error: 'issue IT-7 cannot be seen with your Linear access' }));
    expect(await target.rawStore.listStatusAsksSince(GROUP_ID, new Date(0))).toEqual([]);

    const outsideTeam = await askOfficer(target, { filter: { team: 'IT' } });
    expect(outsideTeam.is_error).toBe(true);
    expect(outsideTeam.content).toBe(JSON.stringify({ error: '"IT" is not one of your teams; yours: OPS' }));

    const allowed = await askOfficer(target, { issues: ['OPS-12'] });
    expect(allowed.is_error).toBeUndefined();
    const result = JSON.parse(allowed.content) as RoundResult;
    expect(result.asked.map((entry) => [entry.name, entry.topic, entry.issues])).toEqual([['Amina', 'Operations', ['OPS-12']]]);
    const toolNames = ((target.model.requests[0]!.tools ?? []) as { name?: string }[]).map((entry) => entry.name);
    expect(toolNames).toEqual(expect.arrayContaining(['status_round', 'status_round_report']));
  });

  describe('of an executive', () => {
    const askBek = async (target: Harness, name: string, input: unknown): Promise<string> => {
      target.model.script(tool(name, input), text('Done.'));
      await target.send(topicText(TG.bek, GROUP_ID, ASK_TOPIC, `${BOT_MENTION} ask for status`));
      return String(lastToolResult(target).content);
    };

    it('asks about no task of a team that is not theirs, in the words for one that does not exist', async () => {
      const { target } = await officerHarness();

      const outside = await askBek(target, 'status_round', { issues: ['OPS-12'] });
      const missing = await askBek(target, 'status_round', { issues: ['OPS-999'] });

      expect(outside).toContain('error');
      expect(outside.replaceAll('OPS-12', '#')).toBe(missing.replaceAll('OPS-999', '#'));
      expect(await target.rawStore.listStatusAsksSince(GROUP_ID, new Date(0))).toEqual([]);
    });

    it.each([
      ['asks for somebody still in the team', true, 1],
      ['asks nobody for somebody who left the team after the card', false, 0],
    ])('the press %s', async (_what, stays, sent) => {
      const { target, linear } = await officerHarness();
      linear.members['team-ops']!.push('lu-bek');
      target.model.script(tool('list_issues', {}), tool('status_round', { issues: ['OPS-12'] }), text('Confirm the card.'));
      await target.send(topicText(TG.bek, GROUP_ID, ASK_TOPIC, `${BOT_MENTION} ask for status`));
      if (!stays) linear.members['team-ops'] = ['lu-amina', 'lu-olim'];

      await target.press(TG.bek, target.tg.cardsIn(GROUP_ID).at(-1)!, '✅ Do it');

      expect(await target.rawStore.listStatusAsksSince(GROUP_ID, new Date(0))).toHaveLength(sent);
      expect(target.tg.messagesIn(GROUP_ID, OPS_TOPIC)).toHaveLength(sent);
    });

    it('leaves out at the press only the task they do not reach any more, and a reply to the card gives its words no longer', async () => {
      const { target, linear } = await officerHarness();
      linear.members['team-ops']!.push('lu-bek');
      Object.assign(linear.issues.find(({ identifier }) => identifier === 'IT-7')!, { assigneeId: 'lu-amina', assigneeName: 'Amina K.', assigneeEmail: 'amina@uzsu.example' });
      target.model.script(tool('list_issues', {}), tool('status_round', { issues: ['OPS-12', 'IT-7'] }), text('Confirm the card.'));
      await target.send(topicText(TG.bek, GROUP_ID, ASK_TOPIC, `${BOT_MENTION} ask for status`));
      const card = target.tg.cardsIn(GROUP_ID).at(-1)!;
      linear.members['team-ops'] = ['lu-amina', 'lu-olim'];
      target.now.value = new Date(target.now.value.getTime() + 11 * 60 * 1000);
      target.model.script(text('Noted.'));
      await target.send(replyToBotInTopic(TG.bek, GROUP_ID, ASK_TOPIC, card.messageId, 'what is this?'));

      await target.press(TG.bek, card, '✅ Do it');

      expect(JSON.stringify(target.model.requests.at(-1)!.messages)).toContain('A card that cannot be shown to this person now');
      expect(target.tg.textsIn(GROUP_ID, OPS_TOPIC)).toEqual([expect.stringContaining('Renew the domain')]);
      expect(target.tg.message(GROUP_ID, card.messageId).text).toContain('✅ Status asked.\nNot asked: OPS-12 (not found).');
    });

    it('asks nobody once no Linear account is linked to them, and says that on the card', async () => {
      const { target, linear } = await officerHarness();
      linear.members['team-ops']!.push('lu-bek');
      target.model.script(tool('list_issues', {}), tool('status_round', { issues: ['OPS-12'] }), text('Confirm the card.'));
      await target.send(topicText(TG.bek, GROUP_ID, ASK_TOPIC, `${BOT_MENTION} ask for status`));
      const card = target.tg.cardsIn(GROUP_ID).at(-1)!;
      linear.users.splice(linear.users.findIndex(({ id }) => id === 'lu-bek'), 1);

      await target.press(TG.bek, card, '✅ Do it');

      expect(target.tg.messagesIn(GROUP_ID, OPS_TOPIC)).toEqual([]);
      expect(target.tg.message(GROUP_ID, card.messageId).text).toContain('no Linear account is linked to you now. Leadership can connect it in the people register.');
    });

    it('is reported to them with each ask cut to their teams', async () => {
      const { target } = await officerHarness();
      await seedAsk(target, { messageId: 500, personTelegramId: TG.amina.id, issueIdentifiers: ['OPS-12', 'IT-7'] });
      await seedAsk(target, { messageId: 501, personTelegramId: TG.amina.id, issueIdentifiers: ['OPS-12'] });

      const report = JSON.parse(await askBek(target, 'status_round_report', {})) as { asks: { issues: string[] }[] };

      expect(report.asks.map((entry) => entry.issues)).toEqual([['IT-7']]);
    });

    it('carries into a reply only the asked issues of their teams', async () => {
      const { target } = await officerHarness();
      await seedAsk(target, { messageId: 500, personTelegramId: TG.amina.id, issueIdentifiers: ['OPS-12', 'IT-7'] });
      const before = target.model.requests.length;
      target.model.script(text('Noted.'));

      await target.send(replyToBotInTopic(TG.bek, GROUP_ID, OPS_TOPIC, 500, 'What about these?'));

      const block = statusBlockOf(target, before)!;
      expect(block).toContain('Asked issues: IT-7.');
      expect(block).not.toMatch(/OPS-12|Book the hall/);
    });
  });

  it('offers members no status tool and refuses the call without sending anything', async () => {
    const MEMBERS = -1001000000400;
    const register: AccessRegister = {
      on: true,
      groups: [
        { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
        { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' },
      ],
      exec: [TG.amina.id, TG.bek.id],
      brief: [],
      mail: new Map(),
      owner: TG.amina.id,
      members: { dailyRequests: 200, maxAnswerTokens: 400 },
    };
    h = await createHarness({ register });
    h.tg.setStatus(GROUP_ID, TG.member.id, 'left');
    h.tg.setStatus(MEMBERS, TG.member.id, 'member');
    h.model.script(tool('status_round', { issues: ['OPS-12'] }), text('No.'));
    await h.send(groupText(TG.member, MEMBERS, `${BOT_MENTION} ask for status`));

    const toolNames = ((h.model.requests[0]!.tools ?? []) as { name?: string }[]).map((entry) => entry.name);
    expect(toolNames).not.toContain('status_round');
    expect(toolNames).not.toContain('status_round_report');
    expect(lastToolResult(h)).toMatchObject({ is_error: true, content: JSON.stringify({ error: MEMBER_TOOL_REFUSAL }) });
    expect(await h.rawStore.listStatusAsksSince(MEMBERS, new Date(0))).toEqual([]);
    expect(h.tg.messagesTo(MEMBERS).filter((call) => String(call.payload.text).includes(STATUS_ASK_FOOTER))).toEqual([]);
  });
});

const DAY_MS = 24 * 60 * 60 * 1000;
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

async function seedAsk(
  target: Harness,
  over: { messageId: number; personTelegramId: number; issueIdentifiers: string[]; ageDays?: number; answered?: boolean; threadId?: number },
): Promise<void> {
  const askedAt = new Date(target.now.value.getTime() - (over.ageDays ?? 0) * DAY_MS);
  await target.rawStore.createStatusAsk({
    chatId: GROUP_ID,
    messageId: over.messageId,
    threadId: over.threadId ?? OPS_TOPIC,
    personTelegramId: over.personTelegramId,
    issueIdentifiers: over.issueIdentifiers,
    askedByTelegramId: TG.amina.id,
    askedAt,
  });
  if (over.answered === true) await target.rawStore.markStatusAskAnswered(GROUP_ID, over.messageId, over.personTelegramId, askedAt);
}

function statusBlockOf(target: Harness, requestIndex: number): string | undefined {
  return textBlocks(target.model.requests[requestIndex]!).find((block) => block.startsWith(STATUS_REPLY_BLOCK));
}

describe('reply to a later Rais message', () => {
  const LATER = 900;

  it.each<[string, { ageDays?: number; answered?: boolean; personTelegramId?: number }]>([
    ['an ask older than 7 days', { ageDays: 8 }],
    ['an answered ask', { answered: true }],
    ['the ask of another person', { personTelegramId: TG.bek.id }],
  ])('carries no status context for %s', async (_label, over) => {
    await seedAsk(h, { messageId: 500, personTelegramId: TG.amina.id, issueIdentifiers: ['OPS-12'], ...over });
    const before = h.model.requests.length;
    h.model.script(text('Noted.'));
    await h.send(replyToBotInTopic(TG.amina, GROUP_ID, OPS_TOPIC, LATER, 'OPS-12 is done.'));

    expect(h.model.requests.length).toBe(before + 1);
    expect(statusBlockOf(h, before)).toBeUndefined();
    const asks = await h.rawStore.listStatusAsksSince(GROUP_ID, new Date(0));
    expect(asks.map((ask) => ask.answeredAt === null)).toEqual([over.answered === true ? false : true]);
  });

  it('carries the context of the replier own 6 day old ask and marks it answered', async () => {
    await seedAsk(h, { messageId: 500, personTelegramId: TG.amina.id, issueIdentifiers: ['OPS-12'], ageDays: 6 });
    const before = h.model.requests.length;
    h.model.script(text('Noted.'));
    await h.send(replyToBotInTopic(TG.amina, GROUP_ID, OPS_TOPIC, LATER, 'OPS-12 is done.'));
    expect(statusBlockOf(h, before)).toContain('Asked issues: OPS-12.');
    expect((await h.rawStore.listStatusAsksSince(GROUP_ID, new Date(0)))[0]!.answeredAt).toEqual(h.now.value);
  });
});

describe('answered mark after admission', () => {
  it('marks a direct reply answered only once the model call is admitted', async () => {
    await seedAsk(h, { messageId: 500, personTelegramId: TG.amina.id, issueIdentifiers: ['OPS-12'] });
    h.model.repeat(text('ok'));
    for (let i = 0; i < 30; i += 1) await h.send(topicText(TG.amina, GROUP_ID, ASK_TOPIC, `${BOT_MENTION} question ${i}`));
    const calls = h.model.requests.length;

    await h.send(replyToBotInTopic(TG.amina, GROUP_ID, OPS_TOPIC, 500, 'OPS-12 is done.'));
    expect(h.model.requests).toHaveLength(calls);
    expect((await h.rawStore.listStatusAsksSince(GROUP_ID, new Date(0)))[0]!.answeredAt).toBeNull();

    h.now.value = new Date(h.now.value.getTime() + 2 * 60 * 60 * 1000);
    await h.send(replyToBotInTopic(TG.amina, GROUP_ID, OPS_TOPIC, 500, 'OPS-12 is done.'));
    expect(h.model.requests).toHaveLength(calls + 1);
    expect((await h.rawStore.listStatusAsksSince(GROUP_ID, new Date(0)))[0]!.answeredAt).not.toBeNull();
  });
});

describe('status reply scope', () => {
  it('has the status and Linear change tools loaded with their rules, whatever the words of the reply are', async () => {
    await seedAsk(h, { messageId: 500, personTelegramId: TG.amina.id, issueIdentifiers: ['OPS-12'] });
    const before = h.model.requests.length;
    h.model.script(text('Noted.'));

    await h.send(replyToBotInTopic(TG.amina, GROUP_ID, OPS_TOPIC, 500, 'all good, finished yesterday'));

    const [, loads, given, rules] = h.model.requests[before]!.messages;
    expect((loads!.content as { input: unknown }[]).map((block) => block.input)).toEqual([{ group: 'linear_changes' }, { group: 'status' }]);
    expect(JSON.stringify(given)).toContain('{"type":"tool_reference","tool_name":"linear_batch"}');
    expect(JSON.stringify(given)).toContain('{"type":"tool_reference","tool_name":"status_round"}');
    expect(rules!.role).toBe('system');
    expect(rules!.content).toContain('Status rounds: status_round asks people about their Linear issues');
  });

  it('shows an officer only the asked issues of their own teams', async () => {
    const { target } = await officerHarness();
    await seedAsk(target, { messageId: 500, personTelegramId: OFFICER.id, issueIdentifiers: ['OPS-12', 'IT-7'] });
    const before = target.model.requests.length;
    target.model.script(text('Noted.'));
    await target.send(replyToBotInTopic(OFFICER, GROUP_ID, OPS_TOPIC, 500, 'OPS-12 is done.'));

    const block = statusBlockOf(target, before)!;
    expect(block).toContain('Asked issues: OPS-12.');
    expect(block).toContain('- OPS-12 Book the hall for the winter meetup: state Todo');
    expect(block).not.toContain('IT-7');
    expect(block).not.toContain('Renew the domain');
    expect((await target.rawStore.listStatusAsksSince(GROUP_ID, new Date(0)))[0]!.answeredAt).not.toBeNull();
  });

  it('gives an officer no block when none of the asked issues is in their teams', async () => {
    const { target } = await officerHarness();
    await seedAsk(target, { messageId: 500, personTelegramId: OFFICER.id, issueIdentifiers: ['IT-7'] });
    const before = target.model.requests.length;
    target.model.script(text('Noted.'));
    await target.send(replyToBotInTopic(OFFICER, GROUP_ID, OPS_TOPIC, 500, 'IT-7 is done.'));
    expect(statusBlockOf(target, before)).toBeUndefined();
  });

  it('gives a member without a Linear link no block and no card instruction, but a direct reply still marks the ask answered', async () => {
    const linear = new FakeLinear({ users: [...USERS, OFFICER_USER], members: { 'team-ops': ['lu-amina', 'lu-olim'], 'team-it': ['lu-bek', 'lu-bot'] } });
    const target = await createHarness({ register: officerRegister(), linearClient: linear });
    await target.rawStore.insertRegisterPerson({ name: 'Olim', telegramId: OFFICER.id, source: 'card', now: target.now.value });
    await seedAsk(target, { messageId: 500, personTelegramId: OFFICER.id, issueIdentifiers: ['OPS-12'] });
    target.model.script(text('Noted.'));
    await target.send(replyToBotInTopic(OFFICER, GROUP_ID, OPS_TOPIC, 500, 'OPS-12 is done, your status round can close.'));

    expect(target.model.requests).toHaveLength(1);
    expect(statusBlockOf(target, 0)).toBeUndefined();
    expect(JSON.stringify(target.model.requests[0]!.messages)).not.toContain('Status ask reply');
    expect(JSON.stringify(target.model.requests[0]!)).not.toContain('Status rounds:');
    expect((await target.rawStore.listStatusAsksSince(GROUP_ID, new Date(0)))[0]!.answeredAt).not.toBeNull();
  });
});

describe('topic names are not overwritten by an older name', () => {
  it('keeps an edited name when a later message replies to the opening message', async () => {
    h = await createHarness();
    await h.send(topicCreated(TG.amina, GROUP_ID, 5, 'Operations'));
    await h.send(topicEdited(TG.bek, GROUP_ID, 5, 'Ops Renamed'));
    await h.send(
      topicText(TG.amina, GROUP_ID, 5, 'hello', {
        reply_to_message: {
          message_id: 5,
          date: 0,
          chat: groupChat(GROUP_ID),
          from: TG.amina,
          message_thread_id: 5,
          is_topic_message: true,
          forum_topic_created: { name: 'Operations', icon_color: 0x6fb9f0 },
        },
      }),
    );
    const names = (await h.rawStore.listForumTopics(GROUP_ID)).map((topic) => [topic.threadId, topic.name]);
    expect(names).toContainEqual([5, 'Ops Renamed']);
    expect(names).not.toContainEqual([5, 'Operations']);
  });
});

describe('topic recorder writes', () => {
  it('writes an unchanged topic name once and nothing for a chat that is not a forum', async () => {
    h = await createHarness();
    await h.send(groupText(TG.amina, GROUP_ID, 'one'));
    await h.send(groupText(TG.amina, GROUP_ID, 'two'));
    expect(h.storeCalls.filter((call) => call === 'saveForumTopic')).toHaveLength(1);

    const plain = await createHarness();
    for (const word of ['one', 'two']) {
      const update = groupText(TG.amina, GROUP_ID, word);
      (update.message!.chat as { is_forum?: boolean }).is_forum = false;
      await plain.send(update);
    }
    expect(plain.storeCalls.filter((call) => call === 'saveForumTopic')).toHaveLength(0);
    expect(await plain.rawStore.listForumTopics(GROUP_ID)).toEqual([]);
  });
});

describe('a reply to one chunk of a split round', () => {
  it('marks every ask of the round answered and shows both issue sets', async () => {
    await addRegister(h, { name: 'Amina', telegramId: TG.amina.id, telegramUsername: 'aminak', linearId: 'lu-amina', team: 'Operations' });
    await h.send(topicCreated(TG.amina, GROUP_ID, OPS_TOPIC, 'Operations'));
    const identifiers: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      const identifier = `OPS-${100 + i}`;
      identifiers.push(identifier);
      addOpsIssue(h, identifier, `Long task ${i} ${'x'.repeat(230)}`, { id: 'lu-amina', name: 'Amina K.', email: 'amina@uzsu.example' }, `${'Detail '.repeat(30)}end.`);
    }
    let tick = h.now.value.getTime();
    Object.defineProperty(h.now, 'value', { get: () => new Date((tick += 1000)) });
    const round = await runRound(h, { issues: identifiers });
    expect(round.asked.length).toBeGreaterThan(1);
    const [first, second] = round.asked;
    const before = h.model.requests.length;
    h.model.script(text('Noted.'));
    await h.send(replyToBotInTopic(TG.amina, GROUP_ID, OPS_TOPIC, second!.messageId, 'All of it is on track.'));

    const block = statusBlockOf(h, before);
    expect(block).toBeDefined();
    for (const identifier of [...first!.issues, ...second!.issues]) expect(block).toContain(identifier);
    const asks = await h.rawStore.listStatusAsksSince(GROUP_ID, new Date(0));
    expect(asks).toHaveLength(round.asked.length);
    expect(asks.every((ask) => ask.answeredAt !== null)).toBe(true);
  });
});

describe('status_round limits', () => {
  it('is refused in a turn that replies to another person\'s voice note', async () => {
    await setupTwoTeams(h);
    h.tg.addFile('vn', JPEG);
    h.model.script(tool('status_round', { issues: ['OPS-12'] }), text('No.'));
    await h.send(
      topicText(TG.amina, GROUP_ID, ASK_TOPIC, `${BOT_MENTION} ask for status`, {
        reply_to_message: { message_id: 1, date: 0, chat: groupChat(GROUP_ID), from: TG.bek, voice: { file_id: 'vn', file_unique_id: 'vn', duration: 3, file_size: JPEG.length } },
      }),
    );
    expect(lastToolResult(h)).toMatchObject({ is_error: true, content: JSON.stringify({ error: STATUS_ROUND_TURN_REFUSAL }) });
    expect(await h.rawStore.listStatusAsksSince(GROUP_ID, new Date(0))).toEqual([]);
    expect(h.tg.messagesIn(GROUP_ID, OPS_TOPIC)).toHaveLength(0);
  });

  it('refuses a second status_round in the same turn', async () => {
    await setupTwoTeams(h);
    h.model.script(tool('status_round', { issues: ['OPS-12'] }), tool('status_round', { issues: ['OPS-13'] }), text('Asked.'));
    await h.send(topicText(TG.amina, GROUP_ID, ASK_TOPIC, `${BOT_MENTION} ask for status`));

    expect(h.model.toolResults(1)[0]).not.toMatchObject({ is_error: true });
    expect(h.model.toolResults(2)[0]).toMatchObject({ is_error: true, content: JSON.stringify({ error: STATUS_ROUND_ONCE_REFUSAL }) });
    expect(h.tg.messagesIn(GROUP_ID, OPS_TOPIC)).toHaveLength(1);
    expect((await h.rawStore.listStatusAsksSince(GROUP_ID, new Date(0))).map((ask) => ask.issueIdentifiers)).toEqual([['OPS-12']]);
  });

  it('splits one person\'s 20 long issues into messages under 3500 characters and asks every issue once', async () => {
    await addRegister(h, { name: 'Amina', telegramId: TG.amina.id, telegramUsername: 'aminak', linearId: 'lu-amina', team: 'Operations' });
    await h.send(topicCreated(TG.amina, GROUP_ID, OPS_TOPIC, 'Operations'));
    const identifiers: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      const identifier = `OPS-${100 + i}`;
      identifiers.push(identifier);
      addOpsIssue(h, identifier, `Long task ${i} ${'x'.repeat(230)}`, { id: 'lu-amina', name: 'Amina K.', email: 'amina@uzsu.example' }, `${'Detail '.repeat(30)}end.`);
    }
    // Every read of the clock moves it on, so a timestamp taken per message would differ between the messages of the round.
    let tick = h.now.value.getTime();
    Object.defineProperty(h.now, 'value', { get: () => new Date((tick += 1000)) });
    const result = await runRound(h, { issues: identifiers });

    expect(result.skipped).toEqual([]);
    expect(result.asked.length).toBeGreaterThan(1);
    expect(result.asked.flatMap((entry) => entry.issues)).toEqual(identifiers);
    for (const entry of result.asked) {
      expect(h.tg.message(GROUP_ID, entry.messageId).text.length).toBeLessThan(3500);
      expect(entry.threadId).toBe(OPS_TOPIC);
    }
    const asks = await h.rawStore.listStatusAsksSince(GROUP_ID, new Date(0));
    expect(asks.flatMap((ask) => ask.issueIdentifiers)).toEqual(identifiers);
    expect(asks).toHaveLength(result.asked.length);
    expect(new Set(asks.map((ask) => ask.askedAt.getTime())).size).toBe(1);
  });

  it('asks in the asking topic and reports the person as asked when the team topic is gone', async () => {
    await setupTwoTeams(h);
    h.tg.failNext('sendMessage', 400, 'Bad Request: message thread not found', GROUP_ID);
    const result = await runRound(h, { issues: ['OPS-12'] });

    expect(result.skipped).toEqual([]);
    expect(result.asked).toEqual([{ name: 'Amina', topic: 'topic 20', threadId: ASK_TOPIC, messageId: anyNumber, issues: ['OPS-12'] }]);
    expect(h.tg.message(GROUP_ID, result.asked[0]!.messageId).threadId).toBe(ASK_TOPIC);
    const asks = await h.rawStore.listStatusAsksSince(GROUP_ID, new Date(0));
    expect(asks.map((ask) => [ask.threadId, ask.issueIdentifiers])).toEqual([[ASK_TOPIC, ['OPS-12']]]);
  });

  it('shows an officer the report with each ask cut to their own teams and drops asks left empty', async () => {
    const { target } = await officerHarness();
    await seedAsk(target, { messageId: 500, personTelegramId: TG.amina.id, issueIdentifiers: ['OPS-12', 'IT-7'] });
    await seedAsk(target, { messageId: 501, personTelegramId: TG.bek.id, issueIdentifiers: ['IT-7'] });
    target.model.script(tool('status_round_report', {}), text('Done.'));
    await target.send(topicText(OFFICER, GROUP_ID, ASK_TOPIC, `${BOT_MENTION} who has not answered?`));

    const result = JSON.parse(String(lastToolResult(target).content)) as {
      asks: { issues: string[] }[];
      unanswered: { issues: string[] }[];
    };
    expect(result.asks.map((entry) => entry.issues)).toEqual([['OPS-12']]);
    expect(result.unanswered.map((entry) => entry.issues)).toEqual([['OPS-12']]);
  });
});

describe('status_round_report officer scope reads', () => {
  it('fails the report instead of dropping issues when Linear cannot be read', async () => {
    const { target, linear } = await officerHarness();
    await seedAsk(target, { messageId: 500, personTelegramId: TG.amina.id, issueIdentifiers: ['OPS-12'] });
    const read = vi.spyOn(linear, 'getIssue').mockRejectedValueOnce(new Error('linear down'));
    target.model.script(tool('status_round_report', {}), text('Could not.'));
    await target.send(topicText(OFFICER, GROUP_ID, ASK_TOPIC, `${BOT_MENTION} who has not answered?`));

    expect(read).toHaveBeenCalledTimes(1);
    const result = lastToolResult(target);
    expect(result.is_error).toBe(true);
    expect(JSON.parse(String(result.content))).not.toHaveProperty('asks');
  });
});

describe('status_round_report officer scope with workspaces', () => {
  /** Two workspaces with an Operations team each; the officer is in the German one alone. */
  async function workspaceOfficer(): Promise<{ target: Harness; de: FakeLinear }> {
    const de = new FakeLinear({ users: [...USERS, OFFICER_USER], members: { 'team-ops': [OFFICER_USER.id], 'team-it': [] } });
    const uk = new FakeLinear({ users: [...USERS] });
    const linearClient = new WorkspaceLinearClient([{ label: 'DE', client: de }, { label: 'UK', client: uk }]);
    const target = await createHarness({ register: officerRegister(), linearClient });
    await target.rawStore.insertRegisterPerson({ name: 'Olim', telegramId: OFFICER.id, linearId: `DE:${OFFICER_USER.id}`, source: 'card', now: target.now.value });
    return { target, de };
  }

  async function report(target: Harness): Promise<{ asks: { issues: string[] }[] }> {
    target.model.script(tool('status_round_report', {}), text('Done.'));
    await target.send(topicText(OFFICER, GROUP_ID, ASK_TOPIC, `${BOT_MENTION} who has not answered?`));
    return JSON.parse(String(lastToolResult(target).content)) as { asks: { issues: string[] }[] };
  }

  it('keeps only the issues whose team now, in the officer own workspace, is theirs, whatever team they were asked about in', async () => {
    const { target, de } = await workspaceOfficer();
    await seedAsk(target, { messageId: 500, personTelegramId: TG.amina.id, issueIdentifiers: ['DE:OPS-12', 'UK:OPS-12', 'DE:IT-7'] });
    await seedAsk(target, { messageId: 501, personTelegramId: TG.bek.id, issueIdentifiers: ['UK:OPS-12', 'de:OPS-13'] });

    expect((await report(target)).asks.map((entry) => entry.issues)).toEqual([['OPS-12'], ['OPS-13']]);

    // Linear still finds a task by the key of the team it was in.
    const [operations, it] = [de.teams.find(({ key }) => key === 'OPS')!, de.teams.find(({ key }) => key === 'IT')!];
    de.issues.find(({ identifier }) => identifier === 'OPS-12')!.team = it;
    de.issues.find(({ identifier }) => identifier === 'IT-7')!.team = operations;

    expect((await report(target)).asks.map((entry) => entry.issues)).toEqual([['IT-7'], ['OPS-13']]);
  });

  it('does not read the teams for a report of bare identifiers only', async () => {
    const { target, linear } = await officerHarness();
    await seedAsk(target, { messageId: 500, personTelegramId: TG.amina.id, issueIdentifiers: ['OPS-12', 'IT-7'] });
    const teams = vi.spyOn(linear, 'listTeams');
    const result = JSON.parse(String((await (async () => {
      target.model.script(tool('status_round_report', {}), text('Done.'));
      await target.send(topicText(OFFICER, GROUP_ID, ASK_TOPIC, `${BOT_MENTION} who has not answered?`));
      return lastToolResult(target);
    })()).content)) as { asks: { issues: string[] }[] };

    expect(result.asks.map((entry) => entry.issues)).toEqual([['OPS-12']]);
    expect(teams).not.toHaveBeenCalled();
  });
});

describe('status_round edges', () => {
  it('keeps only the issues due within the given days, overdue ones included', async () => {
    await setupTwoTeams(h);
    // Today is 2026-11-08: OPS-13 is due 2026-11-10, OPS-12 on 2026-11-20, OPS-14 has no date.
    const result = await runRound(h, { filter: { team: 'OPS', due_within_days: 3 } });
    expect(result.asked.map((entry) => [entry.name, entry.issues])).toEqual([['Amina', ['OPS-13']]]);

    h.linear.issues.find((issue) => issue.identifier === 'OPS-12')!.dueDate = '2026-11-01';
    h.model.script(tool('status_round', { filter: { team: 'OPS', due_within_days: 0 } }), text('Asked.'));
    await h.send(topicText(TG.bek, GROUP_ID, ASK_TOPIC, `${BOT_MENTION} ask again`));
    const again = JSON.parse(String(lastToolResult(h).content)) as RoundResult;
    expect(again.asked.map((entry) => entry.issues)).toEqual([['OPS-12']]);
  });

  it('is refused in a private chat and posts nothing', async () => {
    await setupTwoTeams(h);
    h.model.script(tool('status_round', { issues: ['OPS-12'] }), text('No.'));
    await h.send(privateText(TG.amina, 'ask for status'));
    expect(lastToolResult(h)).toMatchObject({
      is_error: true,
      content: JSON.stringify({ error: 'Status rounds are asked in a group chat, not in a private chat. Nothing was sent.' }),
    });
    expect(await h.rawStore.listStatusAsksSince(GROUP_ID, new Date(0))).toEqual([]);
    expect(h.tg.messagesTo(TG.amina.id).filter((call) => String(call.payload.text).includes(STATUS_ASK_FOOTER))).toEqual([]);
  });

  it('never uses the topics of another chat', async () => {
    await addRegister(h, { name: 'Amina', telegramId: TG.amina.id, linearId: 'lu-amina', team: 'Operations' });
    const OTHER = -1001999999999;
    await h.rawStore.saveForumTopic({ chatId: OTHER, threadId: 77, name: 'Operations', now: h.now.value });
    const result = await runRound(h, { issues: ['OPS-12'] });

    expect(result.asked).toEqual([{ name: 'Amina', topic: 'topic 20', threadId: ASK_TOPIC, messageId: anyNumber, issues: ['OPS-12'] }]);
    expect(h.tg.messagesTo(OTHER)).toEqual([]);
    expect(h.tg.messagesIn(GROUP_ID, 77)).toEqual([]);
  });

  it('cuts a description over 120 characters to 120 characters ending in an ellipsis', async () => {
    await addRegister(h, { name: 'Amina', telegramId: TG.amina.id, linearId: 'lu-amina', team: 'Operations' });
    h.linear.issues[0]!.description = 'a'.repeat(200);
    const result = await runRound(h, { issues: ['OPS-12'] });
    const lines = h.tg.message(GROUP_ID, result.asked[0]!.messageId).text.split('\n');
    expect(lines).toContain(`${'a'.repeat(119)}…`);
    expect(lines.some((line) => line.includes('a'.repeat(120)))).toBe(false);
  });

  it('asks in the General thread of a group that is not a forum, with no thread id', async () => {
    await addRegister(h, { name: 'Amina', telegramId: TG.amina.id, linearId: 'lu-amina', team: 'Operations' });
    h.model.script(tool('status_round', { issues: ['OPS-12'] }), text('Asked.'));
    const update = groupText(TG.amina, GROUP_ID, `${BOT_MENTION} ask for status`);
    (update.message!.chat as { is_forum?: boolean }).is_forum = false;
    await h.send(update);

    const result = JSON.parse(String(lastToolResult(h).content)) as RoundResult;
    expect(result.asked).toEqual([{ name: 'Amina', topic: 'General', threadId: 1, messageId: anyNumber, issues: ['OPS-12'] }]);
    const sent = h.tg.messagesTo(GROUP_ID).find((call) => call.messageId === result.asked[0]!.messageId)!;
    expect(sent.payload.message_thread_id).toBeUndefined();
    expect((await h.rawStore.listStatusAsksSince(GROUP_ID, new Date(0))).map((ask) => ask.threadId)).toEqual([1]);
  });
});

describe('two workspaces sharing the team key OPS', () => {
  const AMINA_USER: LinearUser = { id: 'amina', name: 'Amina K.', email: 'amina@uzsu.example' };
  const OLIM_USER: LinearUser = { id: 'olim', name: 'Olim Linear', email: 'olim@uzsu.example' };

  function workspace(prefix: string, users: LinearUser[]): FakeLinear {
    const team: LinearTeam = { id: `${prefix}-team`, key: 'OPS', name: 'Operations' };
    const state: LinearState = { id: `${prefix}-todo`, name: 'Todo', type: 'unstarted', position: 1 };
    const issue: LinearIssue = {
      id: `${prefix}-issue-12`,
      identifier: 'OPS-12',
      title: `${prefix} task`,
      url: `https://linear.app/${prefix}/issue/OPS-12`,
      dueDate: null,
      updatedAt: '2026-11-01T10:00:00.000Z',
      team,
      state,
      assigneeId: AMINA_USER.id,
      assigneeName: AMINA_USER.name,
      assigneeEmail: AMINA_USER.email,
      description: null,
    };
    return new FakeLinear({ teams: [team], states: { [team.id]: [state] }, users, issues: [issue] });
  }

  async function sharedHarness(): Promise<Harness> {
    const linear = new WorkspaceLinearClient([
      { label: 'IT', client: workspace('it', [AMINA_USER]) },
      { label: 'OPS', client: workspace('ops', [AMINA_USER, OLIM_USER]) },
    ]);
    const target = await createHarness({ register: officerRegister(), linearClient: linear });
    await addRegister(target, { name: 'Amina', telegramId: TG.amina.id, email: AMINA_USER.email });
    await target.rawStore.insertRegisterPerson({ name: 'Olim', telegramId: OFFICER.id, linearId: 'email:olim@uzsu.example', source: 'card', now: target.now.value });
    return target;
  }

  it('stores each asked issue with its workspace and shows the bare identifier', async () => {
    const target = await sharedHarness();
    const result = await runRound(target, { issues: ['IT:OPS-12', 'OPS:OPS-12'] });

    expect(result.skipped).toEqual([]);
    expect(result.asked.map((entry) => entry.issues)).toEqual([['OPS-12', 'OPS-12']]);
    const [ask] = await target.rawStore.listStatusAsksSince(GROUP_ID, new Date(0));
    expect(ask!.issueIdentifiers).toEqual(['IT:OPS-12', 'OPS:OPS-12']);
    const posted = target.tg.message(GROUP_ID, result.asked[0]!.messageId).text;
    expect(posted).toContain('• OPS-12 it task');
    expect(posted).toContain('• OPS-12 ops task');
    expect(posted).not.toContain('IT:OPS-12');
  });

  it('shows the bare numbers on the card that waits for a yes, and on that card once it has run out', async () => {
    const target = await sharedHarness();
    target.model.script(tool('list_issues', {}), tool('status_round', { issues: ['IT:OPS-12', 'OPS:OPS-12'] }), text('Confirm the card.'));
    await target.send(topicText(TG.amina, GROUP_ID, ASK_TOPIC, `${BOT_MENTION} ask for status`));
    const card = target.tg.cardsIn(GROUP_ID).at(-1)!;

    expect(card.text).toBe('Ask for a status?\n\nOPS-12 it task\nOPS-12 ops task\nEach assignee is asked in the topic of their team.');

    // Pressed a day late, when the card has run out.
    target.now.value = new Date(target.now.value.getTime() + 24 * 60 * 60 * 1000);
    await target.press(TG.amina, card, '✅ Do it');

    expect(target.tg.message(GROUP_ID, card.messageId).text).toBe('OPS-12, OPS-12: ⏳ Not confirmed in time, nothing changed.');
  });

  it('cuts an officer report by team id, so the other workspace OPS issue stays hidden', async () => {
    const target = await sharedHarness();
    await seedAsk(target, { messageId: 500, personTelegramId: TG.amina.id, issueIdentifiers: ['IT:OPS-12', 'OPS:OPS-12'] });
    await seedAsk(target, { messageId: 501, personTelegramId: TG.amina.id, issueIdentifiers: ['IT:OPS-12'] });
    target.model.script(tool('status_round_report', {}), text('Done.'));
    await target.send(topicText(OFFICER, GROUP_ID, ASK_TOPIC, `${BOT_MENTION} who has not answered?`));

    const result = JSON.parse(String(lastToolResult(target).content)) as { asks: { issues: string[] }[] };
    expect(result.asks.map((entry) => entry.issues)).toEqual([['OPS-12']]);
  });
});
