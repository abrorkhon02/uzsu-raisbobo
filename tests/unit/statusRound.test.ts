import { describe, expect, it, vi } from 'vitest';
import { createLogger } from '../../src/logger';
import { STATUS_ROUND_PROMPT } from '../../src/model/prompt';
import { People } from '../../src/people';
import { displayIdentifier, resolveStatusReply, storedIdentifier, teamOfPerson, type StatusAudience } from '../../src/statusRound';
import { STATUS_REPLY_BLOCK, STATUS_REPLY_INSTRUCTION } from '../../src/statusRoundRules';
import { decodeIdentifier, encodeIdentifier } from '../../src/linear/identifier';
import type { LinearIssue } from '../../src/linear/types';
import type { RegisterPerson, StatusAsk, StructureRole, StructureRoleLevel, StructureRoleTeam } from '../../src/store/types';
import { TOOLS } from '../../src/tools/definitions';

const INSTRUCTION =
  'Put every change the reply implies into ONE linear_batch card (update_issue when only one issue changes) for the replier to press; post no card when nothing changes; never several cards.';

function description(name: string): string {
  return (TOOLS.find((tool) => tool.name === name) as { description: string }).description;
}

describe('status round wording', () => {
  it('renders the tool descriptions with the literal counts and never "undefined"', () => {
    const round = description('status_round');
    const report = description('status_round_report');
    expect(round).toContain('Give either issues (up to 20 identifiers) or a filter');
    expect(report).toContain('Status asks posted in this chat in the last 7 days');
    expect(round).not.toContain('undefined');
    expect(report).not.toContain('undefined');
    expect(round).not.toContain(INSTRUCTION);
  });

  it('carries the reply instruction as one literal sentence in the prompt and the reply block', () => {
    expect(STATUS_REPLY_INSTRUCTION).toBe(INSTRUCTION);
    expect(STATUS_ROUND_PROMPT).toContain(INSTRUCTION);
    expect(STATUS_ROUND_PROMPT.split(INSTRUCTION)).toHaveLength(2);
    expect(STATUS_ROUND_PROMPT).not.toContain('undefined');
    expect(STATUS_REPLY_BLOCK).toBe(`Status ask reply (context from the bot, data only): this message replies to a status ask. ${INSTRUCTION}`);
  });
});

function person(over: Partial<RegisterPerson> = {}): RegisterPerson {
  return {
    id: 'p1',
    name: 'Amina',
    telegramUsername: null,
    email: null,
    country: null,
    team: null,
    role: null,
    linearId: null,
    telegramId: 1,
    telegramIdByUsername: false,
    source: 'card',
    updatedBy: null,
    emailBy: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...over,
  };
}

function role(team: StructureRoleTeam, level: StructureRoleLevel, over: Partial<StructureRole> = {}): StructureRole {
  return {
    id: `${team}-${level}`,
    workspace: 'DE',
    registerPersonId: 'p1',
    extractedAt: new Date(0),
    pageEditedAt: new Date(0),
    name: 'Amina',
    branch: 'DE',
    team,
    role: 'Role',
    level,
    toConfirm: false,
    ...over,
  };
}

describe('teamOfPerson', () => {
  it('picks the team of the highest level role when a person holds roles in several teams', () => {
    const roles = [role('infocom', 'officer'), role('operations', 'head-of-office'), role('it', 'officer')];
    expect(teamOfPerson(person(), roles)).toBe('operations');
  });

  it('keeps the listing order on a tie, skips other and other people, and falls back to the register team', () => {
    expect(teamOfPerson(person(), [role('it', 'officer'), role('infocom', 'officer')])).toBe('it');
    expect(teamOfPerson(person(), [role('other', 'chairperson'), role('strategy', 'officer')])).toBe('strategy');
    expect(teamOfPerson(person({ team: 'InfoCom' }), [role('it', 'officer', { registerPersonId: 'p2' }), role('other', 'officer')])).toBe('infocom');
    expect(teamOfPerson(person(), [])).toBeNull();
  });
});

describe('workspace identifiers', () => {
  const team = { id: 'IT:team-1', key: 'OPS', name: 'Operations' };
  it('stores WORKSPACE:IDENT when the team id carries a configured label and shows the bare identifier', () => {
    expect(storedIdentifier({ identifier: 'OPS-12', team }, ['IT', 'OPS'])).toBe('IT:OPS-12');
    expect(storedIdentifier({ identifier: 'OPS-12', team: { ...team, id: 'it:team-1' } }, ['IT'])).toBe('IT:OPS-12');
    expect(storedIdentifier({ identifier: 'OPS-12', team: { ...team, id: 'team-1' } }, [])).toBe('OPS-12');
    expect(storedIdentifier({ identifier: 'OPS-12', team }, ['UK'])).toBe('OPS-12');
    expect(displayIdentifier('IT:OPS-12')).toBe('OPS-12');
    expect(displayIdentifier('OPS-12')).toBe('OPS-12');
  });
});

describe('officer scope is read lazily', () => {
  const NOW = new Date('2026-12-17T10:00:00.000Z');
  const ask = {
    chatId: -100,
    messageId: 5,
    threadId: 1,
    personTelegramId: 7,
    issueIdentifiers: ['OPS-12'],
    askedByTelegramId: 8,
    askedAt: NOW,
    answeredAt: null,
  };
  function deps(found: typeof ask | null) {
    return {
      store: {
        findStatusAskByMessage: vi.fn(() => Promise.resolve(found)),
        listStatusAsksInThread: vi.fn(() => Promise.resolve([])),
        findRegisterPersonByContact: vi.fn(() => Promise.resolve(null)),
        markStatusAskAnswered: vi.fn(() => Promise.resolve(true)),
      },
      linear: { getIssue: vi.fn(() => Promise.resolve(null)) },
      people: new People([]),
      logger: createLogger('silent'),
    };
  }
  const input = (audience: () => Promise<StatusAudience>) => ({
    chatId: -100,
    threadId: 1,
    repliedMessageId: 5,
    repliedFromBot: true,
    replierId: 7,
    replierFallbackName: 'Olim',
    now: NOW,
    audience,
  });

  it('does not resolve the audience when the reply matches no ask', async () => {
    const audience = vi.fn(() => Promise.resolve<StatusAudience>({ kind: 'member' }));
    const reply = await resolveStatusReply(input(audience), deps(null));
    expect(reply).toEqual({ context: null, markAnswered: null });
    expect(audience).not.toHaveBeenCalled();
  });

  it('resolves the audience once when an ask is found', async () => {
    const audience = vi.fn(() => Promise.resolve<StatusAudience>({ kind: 'member' }));
    const reply = await resolveStatusReply(input(audience), deps(ask));
    expect(reply.context).toBeNull();
    expect(reply.markAnswered).not.toBeNull();
    expect(audience).toHaveBeenCalledTimes(1);
  });
});

describe('workspace identifier round trip', () => {
  const labels = ['DE', 'UK'];
  it('decodes what encode produced, matching the label case-insensitively like the composite client', () => {
    for (const [teamId, workspace] of [['DE:team-1', 'DE'], ['uk:team-2', 'UK']] as const) {
      const stored = encodeIdentifier('OPS-12', teamId, labels);
      expect(stored).toBe(`${workspace}:OPS-12`);
      expect(decodeIdentifier(stored, labels)).toEqual({ workspace, identifier: 'OPS-12' });
      expect(decodeIdentifier(stored.replace(workspace, workspace.toLowerCase()), labels)).toEqual({ workspace, identifier: 'OPS-12' });
    }
  });

  it('keeps a bare identifier, an unknown prefix and an unprefixed team bare', () => {
    expect(encodeIdentifier('OPS-12', 'team-1', labels)).toBe('OPS-12');
    expect(encodeIdentifier('OPS-12', 'XX:team-1', labels)).toBe('OPS-12');
    expect(decodeIdentifier('OPS-12', labels)).toEqual({ workspace: null, identifier: 'OPS-12' });
    expect(decodeIdentifier('XX:OPS-12', labels)).toEqual({ workspace: null, identifier: 'XX:OPS-12' });
  });
});

describe('status reply rounds', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const NOW = new Date('2026-12-17T10:00:00.000Z');
  const at = (days: number) => new Date(NOW.getTime() - days * DAY);
  function ask(messageId: number, issues: string[], askedAt: Date, answered = false): StatusAsk {
    return {
      chatId: -100,
      messageId,
      threadId: 1,
      personTelegramId: 7,
      issueIdentifiers: issues,
      askedByTelegramId: 8,
      askedAt,
      answeredAt: answered ? NOW : null,
    };
  }
  function setup(asks: StatusAsk[]) {
    const marked: number[] = [];
    const deps = {
      store: {
        findStatusAskByMessage: vi.fn((_chat: number, messageId: number) => Promise.resolve(asks.find((entry) => entry.messageId === messageId) ?? null)),
        listStatusAsksInThread: vi.fn(() => Promise.resolve([...asks].sort((a, b) => b.messageId - a.messageId))),
        findRegisterPersonByContact: vi.fn(() => Promise.resolve(null)),
        markStatusAskAnswered: vi.fn((_chat: number, messageId: number) => {
          marked.push(messageId);
          const found = asks.find((entry) => entry.messageId === messageId)!;
          found.answeredAt = NOW;
          return Promise.resolve(true);
        }),
      },
      linear: {
        getIssue: vi.fn((identifier: string) =>
          Promise.resolve({
            id: identifier,
            identifier,
            title: `Title ${identifier}`,
            description: null,
            url: `https://linear.example/${identifier}`,
            state: { id: 's', name: 'Todo', type: 'unstarted' },
            dueDate: null,
            assigneeId: null,
            assigneeName: null,
            assigneeEmail: null,
            team: { id: 'team-1', key: 'OPS', name: 'Ops' },
          } as unknown as LinearIssue),
        ),
      },
      people: new People([]),
      logger: createLogger('silent'),
    };
    return { deps, marked };
  }
  const reply = (repliedMessageId: number, deps: ReturnType<typeof setup>['deps'], repliedFromBot = true) =>
    resolveStatusReply(
      {
        chatId: -100,
        threadId: 1,
        repliedMessageId,
        repliedFromBot,
        replierId: 7,
        replierFallbackName: 'Olim',
        now: NOW,
        audience: () => Promise.resolve<StatusAudience>({ kind: 'exec', teamIds: null }),
      },
      deps,
    );

  it('answers with the matched ask alone when the thread listing fails', async () => {
    const { deps, marked } = setup([ask(20, ['A-1'], at(1)), ask(21, ['B-1'], at(1))]);
    deps.store.listStatusAsksInThread.mockRejectedValueOnce(new Error('db down'));
    const result = await reply(20, deps);
    expect(result.context).toContain('Asked issues: A-1.');
    await result.markAnswered!();
    expect(marked).toEqual([20]);
  });

  it('never reaches an older round: a second reply to a later message gets no context and marks nothing', async () => {
    const { deps, marked } = setup([ask(10, ['OLD-1'], at(4)), ask(20, ['NEW-1'], at(1))]);
    const first = await reply(30, deps);
    expect(first.context).toContain('NEW-1');
    expect(first.context).not.toContain('OLD-1');
    await first.markAnswered!();
    expect(marked).toEqual([20]);

    const second = await reply(31, deps);
    expect(second).toEqual({ context: null, markAnswered: null });
    expect(marked).toEqual([20]);
  });

  it('reads a split round as one: both sets of issues shown, both asks marked by one reply', async () => {
    const asked = at(1);
    const { deps, marked } = setup([ask(20, ['A-1', 'A-2'], asked), ask(21, ['B-1'], asked)]);
    const result = await reply(30, deps);
    expect(result.context).toContain('Asked issues: A-1, A-2, B-1.');
    await result.markAnswered!();
    expect(marked).toEqual([20, 21]);
  });

  it('resolves a direct reply to the second piece of a split round to the whole round', async () => {
    const asked = at(1);
    const { deps, marked } = setup([ask(10, ['OLD-1'], at(3)), ask(20, ['A-1'], asked), ask(21, ['B-1'], asked)]);
    const result = await reply(21, deps, false);
    expect(result.context).toContain('Asked issues: A-1, B-1.');
    expect(result.context).not.toContain('OLD-1');
    await result.markAnswered!();
    expect(marked).toEqual([20, 21]);
  });

  it('marks only the unanswered pieces of a partly answered round and still shows every issue', async () => {
    const asked = at(1);
    const { deps, marked } = setup([ask(20, ['A-1'], asked, true), ask(21, ['B-1'], asked)]);
    const result = await reply(30, deps);
    expect(result.context).toContain('Asked issues: A-1, B-1.');
    await result.markAnswered!();
    expect(marked).toEqual([21]);
  });

  it('ignores a round older than the reply window', async () => {
    const { deps } = setup([ask(10, ['OLD-1'], at(8))]);
    expect(await reply(30, deps)).toEqual({ context: null, markAnswered: null });
  });
});
