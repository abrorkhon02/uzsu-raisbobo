import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { SUMMARY_SYSTEM } from '../../src/memory/contextBrief';
import { SUMMARY_NOTICE } from '../../src/model/prompt';
import { SUMMARY_DENIED, SUMMARY_SEND_FAILED, SUMMARY_SENT, SUMMARY_UNREACHABLE } from '../../src/summaries/chatSummaries';
import type { StructureRoleInput } from '../../src/store/types';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, groupText, privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DE_INFOCOM = -1001000000701;
const UK_INFOCOM = -1001000000702;
const DE_OPS = -1001000000703;
const UNTAGGED = -1001000000704;

function register(over: Partial<AccessRegister> = {}): AccessRegister {
  return {
    on: true,
    groups: [
      { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec', branch: 'DE', team: 'leadership' },
      { key: 'de-infocom', chatId: DE_INFOCOM, country: 'DE', kind: 'exec', branch: 'DE', team: 'infocom' },
      { key: 'uk-infocom', chatId: UK_INFOCOM, country: 'UK', kind: 'exec', branch: 'UK', team: 'infocom' },
      { key: 'de-ops', chatId: DE_OPS, country: 'DE', kind: 'exec', branch: 'DE', team: 'operations' },
      { key: 'untagged', chatId: UNTAGGED, country: 'DE', kind: 'members' },
    ],
    exec: [TG.amina.id, TG.bek.id],
    brief: [],
    mail: new Map(),
    owner: TG.amina.id,
    members: { dailyRequests: 200, maxAnswerTokens: 400 },
    ...over,
  };
}

let nextId = 500_000;

async function seedMessage(h: Harness, chatId: number, body: string, over: { chatTitle?: string; senderId?: number; senderName?: string; date?: Date } = {}): Promise<number> {
  nextId += 1;
  const messageId = nextId;
  await h.rawStore.recordChatMessage({
    chatId,
    threadId: null,
    messageId,
    senderId: over.senderId ?? TG.bek.id,
    senderName: over.senderName ?? 'Bek',
    chatTitle: over.chatTitle ?? null,
    date: over.date ?? h.now.value,
    text: body,
  });
  return messageId;
}

async function seedFact(h: Harness, chatId: number, body: string, visibility: 'members' | 'exec' = 'members'): Promise<void> {
  await h.rawStore.saveFact({
    text: body,
    savedBy: TG.amina.id,
    sourceChatId: chatId,
    sourceMessageId: null,
    sourceChatTitle: null,
    sourceDate: h.now.value,
    savedAt: h.now.value,
    visibility,
  });
}

async function addPerson(h: Harness, name: string, telegramId: number, telegramUsername?: string): Promise<void> {
  const person = await h.rawStore.insertRegisterPerson({
    name,
    telegramId,
    ...(telegramUsername === undefined ? {} : { telegramUsername }),
    source: 'card',
    now: h.now.value,
  });
  if (person === null) throw new Error(`could not insert ${name}`);
}

async function setRoles(h: Harness, workspace: 'DE' | 'UK', roles: readonly StructureRoleInput[]): Promise<void> {
  await h.rawStore.replaceStructureRoles(workspace, roles, h.now.value, h.now.value);
}

async function aminaInfocomExec(h: Harness): Promise<void> {
  await addPerson(h, 'Amina', TG.amina.id, 'aminak');
  await setRoles(h, 'DE', [{ name: 'Amina', branch: 'DE', team: 'infocom', role: 'Head of InfoCom', level: 'executive', toConfirm: false }]);
}

async function askGroup(h: Harness, user: typeof TG.amina, chatId: number, message: string): Promise<void> {
  await h.send(groupText(user, chatId, `${BOT_MENTION} ${message}`));
}

const toolResult = (h: Harness, requestIndex: number): unknown => JSON.parse(h.model.toolResults(requestIndex)[0]!.content as string);
const summaryRequests = (h: Harness) => h.model.requests.filter((request) => request.system === SUMMARY_SYSTEM);

const summaryInput = (h: Harness): string => {
  const request = summaryRequests(h)[0];
  if (request === undefined) throw new Error('no summary request');
  const content = request.messages[0]?.content;
  return typeof content === 'string' ? content : JSON.stringify(content);
};

describe('summaries of other chats: access', () => {
  it('lets an exec with the matching Structure role summarise that chat', async () => {
    const h = await createHarness({ register: register() });
    await aminaInfocomExec(h);
    await seedMessage(h, DE_INFOCOM, 'We agreed on the spring poster.', { chatTitle: 'DE Info Com' });
    h.model.script(tool('summarize_chat', { chat: 'DE Infocom' }), text('The poster was agreed.'), text('Here is what happened.'));

    await askGroup(h, TG.amina, DE_INFOCOM, 'what happened in DE Infocom lately?');

    expect(summaryInput(h)).toContain('We agreed on the spring poster.');
    const delivered = toolResult(h, 2) as { notice: string; summary: string };
    expect(delivered.notice).toBe(SUMMARY_NOTICE);
    expect(delivered.summary).toBe('The poster was agreed.');
    expect(h.tg.textsTo(DE_INFOCOM).at(-1)).toBe('Here is what happened.');
  });

  it('denies an exec whose role covers another team, without reading the chat', async () => {
    const h = await createHarness({ register: register() });
    await addPerson(h, 'Bek', TG.bek.id);
    await setRoles(h, 'DE', [{ name: 'Bek', branch: 'DE', team: 'operations', role: 'Operations Executive', level: 'executive', toConfirm: false }]);
    await seedMessage(h, DE_INFOCOM, 'secret infocom plan');
    h.model.script(tool('summarize_chat', { chat: 'DE Infocom' }));

    await askGroup(h, TG.bek, DE_OPS, 'what happened in DE Infocom?');

    expect(summaryRequests(h)).toHaveLength(0);
    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.textsTo(DE_OPS).at(-1)).toBe(SUMMARY_DENIED);
    expect(JSON.stringify(h.model.requests)).not.toContain('secret infocom plan');
  });

  it('lets an officer member of the target chat summarise it and denies one who is not a member', async () => {
    const allowed = await createHarness({ register: register() });
    await addPerson(allowed, 'Member', TG.member.id, 'plain_member');
    await setRoles(allowed, 'DE', [{ name: 'Member', branch: 'DE', team: 'infocom', role: 'Officer', level: 'officer', toConfirm: false }]);
    await allowed.rawStore.recordGroupMembership({ chatId: DE_INFOCOM, telegramId: TG.member.id, status: 'member', source: 'import', at: allowed.now.value, allowNewPerson: false });
    await seedMessage(allowed, DE_INFOCOM, 'members only discussion');
    allowed.model.script(tool('summarize_chat', { chat: 'DE Infocom' }), text('The members discussed the plan.'), text('Done.'));

    await askGroup(allowed, TG.member, DE_INFOCOM, 'what happened in DE Infocom?');
    expect(summaryRequests(allowed)).toHaveLength(1);
    expect((toolResult(allowed, 2) as { summary: string }).summary).toBe('The members discussed the plan.');

    const denied = await createHarness({ register: register() });
    await addPerson(denied, 'Member', TG.member.id, 'plain_member');
    await setRoles(denied, 'DE', [{ name: 'Member', branch: 'DE', team: 'infocom', role: 'Officer', level: 'officer', toConfirm: false }]);
    await seedMessage(denied, DE_INFOCOM, 'secret infocom plan');
    denied.model.script(tool('summarize_chat', { chat: 'DE Infocom' }));

    await askGroup(denied, TG.member, DE_OPS, 'what happened in DE Infocom?');
    expect(summaryRequests(denied)).toHaveLength(0);
    expect(denied.tg.textsTo(DE_OPS).at(-1)).toBe(SUMMARY_DENIED);
  });

  it('denies a plain member with no role', async () => {
    const h = await createHarness({ register: register() });
    await seedMessage(h, DE_INFOCOM, 'secret infocom plan');
    h.model.script(tool('summarize_chat', { chat: 'DE Infocom' }));

    await askGroup(h, TG.member, UNTAGGED, 'what happened in DE Infocom?');

    expect(summaryRequests(h)).toHaveLength(0);
    expect(h.tg.textsTo(UNTAGGED).at(-1)).toBe(SUMMARY_DENIED);
    expect(h.tg.textsTo(UNTAGGED).join('\n')).not.toContain('secret infocom plan');
  });

  it('lets a Global team exec summarise that team in every branch and denies another team', async () => {
    const h = await createHarness({
      register: register({ globalRoles: [{ telegramUsername: 'aminak', level: 'executive', team: 'infocom' }] }),
    });
    await addPerson(h, 'Amina', TG.amina.id, 'aminak');
    await seedMessage(h, UK_INFOCOM, 'UK poster approved');
    await seedMessage(h, DE_OPS, 'DE operations secret');
    h.model.script(tool('summarize_chat', { chat: 'UK Infocom' }), text('The UK poster was approved.'), text('Here.'));

    await askGroup(h, TG.amina, UK_INFOCOM, 'what happened in UK Infocom?');
    expect(summaryRequests(h)).toHaveLength(1);
    expect((toolResult(h, 2) as { summary: string }).summary).toBe('The UK poster was approved.');

    h.model.script(tool('summarize_chat', { chat: 'DE Operations' }));
    await askGroup(h, TG.amina, GROUP_ID, 'what happened in DE Operations?');
    expect(h.tg.textsTo(GROUP_ID).at(-1)).toBe(SUMMARY_DENIED);
  });

  it('denies a DE Secretary-General asking about a UK chat', async () => {
    const h = await createHarness({ register: register() });
    await addPerson(h, 'Amina', TG.amina.id);
    await setRoles(h, 'DE', [{ name: 'Amina', branch: 'DE', team: 'leadership', role: 'Secretary-General', level: 'branch-leadership', toConfirm: false }]);
    await seedMessage(h, UK_INFOCOM, 'UK only plan');
    h.model.script(tool('summarize_chat', { chat: 'UK Infocom' }));

    await askGroup(h, TG.amina, GROUP_ID, 'what happened in UK Infocom?');

    expect(summaryRequests(h)).toHaveLength(0);
    expect(h.tg.textsTo(GROUP_ID).at(-1)).toBe(SUMMARY_DENIED);
  });

  it('denies an untagged chat even for the Global Chairperson', async () => {
    const h = await createHarness({ register: register({ globalRoles: [{ telegramId: TG.amina.id, level: 'chairperson', team: 'leadership' }] }) });
    await seedMessage(h, UNTAGGED, 'untagged chat says nothing');
    h.model.script(tool('summarize_chat', { chat: 'untagged' }));

    await askGroup(h, TG.amina, GROUP_ID, 'what happened in untagged?');

    expect(summaryRequests(h)).toHaveLength(0);
    expect(h.tg.textsTo(GROUP_ID).at(-1)).toBe(SUMMARY_DENIED);
  });

  it('denies the next request once the Structure role is removed', async () => {
    const h = await createHarness({ register: register() });
    await aminaInfocomExec(h);
    await seedMessage(h, DE_INFOCOM, 'the plan');
    h.model.script(tool('summarize_chat', { chat: 'DE Infocom' }), text('The plan.'), text('Here.'));
    await askGroup(h, TG.amina, DE_INFOCOM, 'what happened in DE Infocom?');
    expect(summaryRequests(h)).toHaveLength(1);

    await setRoles(h, 'DE', []);
    h.model.script(tool('summarize_chat', { chat: 'DE Infocom' }));
    await askGroup(h, TG.amina, DE_INFOCOM, 'what happened in DE Infocom?');

    expect(summaryRequests(h)).toHaveLength(1);
    expect(h.tg.textsTo(DE_INFOCOM).at(-1)).toBe(SUMMARY_DENIED);
  });

  it('denies a chat listed in memory.exclude', async () => {
    const h = await createHarness({ register: register({ memory: { exclude: [DE_INFOCOM] } }) });
    await aminaInfocomExec(h);
    await seedMessage(h, DE_INFOCOM, 'excluded chat text');
    h.model.script(tool('summarize_chat', { chat: 'DE Infocom' }));

    await askGroup(h, TG.amina, DE_OPS, 'what happened in DE Infocom?');

    expect(summaryRequests(h)).toHaveLength(0);
    expect(h.tg.textsTo(DE_OPS).at(-1)).toBe(SUMMARY_DENIED);
  });
});

describe('summaries of other chats: target resolution', () => {
  it('resolves a chat by its stored title and answers an ambiguous name with its keys', async () => {
    const h = await createHarness({ register: register() });
    await aminaInfocomExec(h);
    await seedMessage(h, DE_INFOCOM, 'the infocom plan', { chatTitle: 'Infocom hub' });
    h.model.script(tool('summarize_chat', { chat: 'Infocom hub' }), text('The plan.'), text('Here.'));
    await askGroup(h, TG.amina, DE_INFOCOM, 'what happened in Infocom hub?');
    expect((toolResult(h, 2) as { summary: string }).summary).toBe('The plan.');

    await seedMessage(h, DE_OPS, 'ops plan', { chatTitle: 'Weekly Sync DE' });
    await seedMessage(h, UK_INFOCOM, 'uk plan', { chatTitle: 'Weekly Sync UK' });
    h.model.script(tool('summarize_chat', { chat: 'Weekly Sync' }));
    await askGroup(h, TG.amina, DE_INFOCOM, 'what happened in Weekly Sync?');
    const answer = h.tg.textsTo(DE_INFOCOM).at(-1)!;
    expect(answer).toContain('de-ops');
    expect(answer).toContain('uk-infocom');
  });
});

describe('summaries of other chats: placement', () => {
  it('answers here in the target chat', async () => {
    const h = await createHarness({ register: register() });
    await aminaInfocomExec(h);
    await seedMessage(h, DE_INFOCOM, 'the infocom plan');
    h.model.script(tool('summarize_chat', { chat: 'DE Infocom' }), text('The plan.'), text('Summary posted here.'));
    await askGroup(h, TG.amina, DE_INFOCOM, 'what happened in DE Infocom?');
    expect(h.tg.textsTo(DE_INFOCOM).at(-1)).toBe('Summary posted here.');
    expect((toolResult(h, 2) as { summary: string }).summary).toBe('The plan.');
  });

  it('answers here in the asker private chat', async () => {
    const h = await createHarness({ register: register() });
    await aminaInfocomExec(h);
    await seedMessage(h, DE_INFOCOM, 'the infocom plan');
    h.model.script(tool('summarize_chat', { chat: 'DE Infocom' }), text('The plan.'), text('Answer in private.'));
    await h.send(privateText(TG.amina, 'what happened in DE Infocom?'));
    expect(h.tg.textsTo(TG.amina.id).at(-1)).toBe('Answer in private.');
    expect((toolResult(h, 2) as { summary: string }).summary).toBe('The plan.');
  });

  it('sends the summary privately from a third group and keeps it out of every group message and later request', async () => {
    const h = await createHarness({ register: register() });
    await aminaInfocomExec(h);
    await seedMessage(h, DE_INFOCOM, 'the infocom plan');
    h.model.script(tool('summarize_chat', { chat: 'DE Infocom' }), text('PRIVATE-SUMMARY-TEXT'));

    await askGroup(h, TG.amina, DE_OPS, 'what happened in DE Infocom?');

    expect(h.tg.textsTo(TG.amina.id)).toEqual(['PRIVATE-SUMMARY-TEXT']);
    expect(h.tg.textsTo(DE_OPS).at(-1)).toBe(SUMMARY_SENT);
    expect(summaryRequests(h)).toHaveLength(1);
    expect(h.model.requests).toHaveLength(2);
    for (const chatId of [GROUP_ID, DE_INFOCOM, UK_INFOCOM, DE_OPS, UNTAGGED, TG.amina.id]) {
      if (chatId === TG.amina.id) continue;
      expect(h.tg.textsTo(chatId).join('\n')).not.toContain('PRIVATE-SUMMARY-TEXT');
    }
    expect(JSON.stringify(h.model.requests.slice(1))).not.toContain('PRIVATE-SUMMARY-TEXT');
  });

  it('asks the asker to start a private chat when the private send fails, sending nothing else', async () => {
    const h = await createHarness({ register: register() });
    await aminaInfocomExec(h);
    await seedMessage(h, DE_INFOCOM, 'the infocom plan');
    h.tg.failNext('sendMessage', 403, "Forbidden: bot can't initiate conversation with a user", TG.amina.id);
    h.model.script(tool('summarize_chat', { chat: 'DE Infocom' }), text('PRIVATE-SUMMARY-TEXT'));

    await askGroup(h, TG.amina, DE_OPS, 'what happened in DE Infocom?');

    expect(h.tg.textsTo(DE_OPS).at(-1)).toBe(SUMMARY_SEND_FAILED);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([]);
    expect(h.tg.textsTo(DE_OPS).join('\n')).not.toContain('PRIVATE-SUMMARY-TEXT');
    expect(h.model.requests).toHaveLength(2);
  });

  it('answers one plain line when the target chat cannot be reached', async () => {
    const h = await createHarness({ register: register() });
    await aminaInfocomExec(h);
    await seedMessage(h, DE_INFOCOM, 'the infocom plan');
    h.tg.failNext('getChat', 400, 'Bad Request: chat not found', DE_INFOCOM);
    h.model.script(tool('summarize_chat', { chat: 'DE Infocom' }));

    await askGroup(h, TG.amina, DE_OPS, 'what happened in DE Infocom?');

    expect(summaryRequests(h)).toHaveLength(0);
    expect(h.tg.textsTo(DE_OPS).at(-1)).toBe(SUMMARY_UNREACHABLE);
    expect(h.tg.textsTo(DE_OPS).join('\n')).not.toContain('the infocom plan');
  });
});

describe('summaries of other chats: material and redaction', () => {
  it('redacts emails and phone numbers in the summary input and output', async () => {
    const h = await createHarness({ register: register() });
    await aminaInfocomExec(h);
    await seedMessage(h, DE_INFOCOM, 'Ask Amina at aminak@uzsu.example or call +49 170 1234567.');
    await seedFact(h, DE_INFOCOM, 'Emergency line +998 90 123 45 67, mail office@uzsu.example');
    h.model.script(
      tool('summarize_chat', { chat: 'DE Infocom' }),
      text('Contact boss@uzsu.example or +49 30 98765432. Poster approved.'),
      text('Here.'),
    );

    await askGroup(h, TG.amina, DE_INFOCOM, 'what happened in DE Infocom?');

    const input = summaryInput(h);
    expect(input).toContain('Ask Amina');
    expect(input).not.toContain('aminak@uzsu.example');
    expect(input).not.toContain('office@uzsu.example');
    expect(input).not.toContain('+49 170 1234567');
    expect(input).not.toContain('+998 90 123 45 67');
    expect(input).toContain('[redacted email]');
    expect(input).toContain('[redacted phone]');

    const delivered = toolResult(h, 2) as { summary: string };
    expect(delivered.summary).toContain('Poster approved.');
    expect(delivered.summary).not.toContain('boss@uzsu.example');
    expect(delivered.summary).not.toContain('+49 30 98765432');
    expect(delivered.summary).toContain('[redacted email]');
    expect(delivered.summary).toContain('[redacted phone]');
  });

  it('includes only the last 30 messages, the target chat saved facts, and exec rows only for an exec', async () => {
    const h = await createHarness({ register: register() });
    await addPerson(h, 'Amina', TG.amina.id);
    await setRoles(h, 'DE', [
      { name: 'Amina', branch: 'DE', team: 'infocom', role: 'Head of InfoCom', level: 'executive', toConfirm: false },
    ]);
    for (let i = 1; i <= 32; i += 1) {
      await seedMessage(h, DE_INFOCOM, `message number ${i}`, { date: new Date(h.now.value.getTime() - (100 - i) * 60_000) });
    }
    const questionId = await seedMessage(h, DE_INFOCOM, 'Exec question');
    await h.rawStore.recordChatMessage({
      chatId: DE_INFOCOM,
      threadId: null,
      messageId: questionId + 10_000,
      senderId: null,
      senderName: 'RaisBobo',
      chatTitle: null,
      date: h.now.value,
      text: 'Exec tier bot answer',
      answer: { replyTo: questionId, askerId: TG.amina.id, tier: 'exec', card: false },
    });
    await seedFact(h, DE_INFOCOM, 'members visible fact');
    await seedFact(h, DE_INFOCOM, 'exec only fact', 'exec');
    await seedFact(h, DE_OPS, 'other chat fact');

    h.model.script(tool('summarize_chat', { chat: 'DE Infocom' }), text('Exec summary.'), text('Here.'));
    await askGroup(h, TG.amina, DE_OPS, 'what happened in DE Infocom?');
    const execInput = summaryInput(h);
    expect(execInput).toContain('message number 32');
    expect(execInput).toContain('message number 5');
    expect(execInput).not.toContain('message number 4\n');
    expect(execInput).not.toContain('message number 1\n');
    expect(execInput).toContain('Exec tier bot answer');
    expect(execInput).toContain('members visible fact');
    expect(execInput).toContain('exec only fact');
    expect(execInput).not.toContain('other chat fact');

    const officer = await createHarness({ register: register() });
    await addPerson(officer, 'Member', TG.member.id, 'plain_member');
    await setRoles(officer, 'DE', [{ name: 'Member', branch: 'DE', team: 'infocom', role: 'Officer', level: 'officer', toConfirm: false }]);
    await officer.rawStore.recordGroupMembership({ chatId: DE_INFOCOM, telegramId: TG.member.id, status: 'member', source: 'import', at: officer.now.value, allowNewPerson: false });
    const q2 = await seedMessage(officer, DE_INFOCOM, 'Exec question');
    await officer.rawStore.recordChatMessage({
      chatId: DE_INFOCOM,
      threadId: null,
      messageId: q2 + 10_000,
      senderId: null,
      senderName: 'RaisBobo',
      chatTitle: null,
      date: officer.now.value,
      text: 'Exec tier bot answer',
      answer: { replyTo: q2, askerId: TG.amina.id, tier: 'exec', card: false },
    });
    await seedFact(officer, DE_INFOCOM, 'members visible fact');
    await seedFact(officer, DE_INFOCOM, 'exec only fact', 'exec');
    await seedFact(officer, DE_OPS, 'other chat fact');
    officer.model.script(tool('summarize_chat', { chat: 'DE Infocom' }), text('Member summary.'), text('Here.'));

    await askGroup(officer, TG.member, DE_INFOCOM, 'what happened in DE Infocom?');
    const officerInput = summaryInput(officer);
    expect(officerInput).toContain('members visible fact');
    expect(officerInput).not.toContain('exec only fact');
    expect(officerInput).not.toContain('other chat fact');
    expect(officerInput).not.toContain('Exec tier bot answer');
  });
});
