import type Anthropic from '@anthropic-ai/sdk';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { text, tool, tools } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { privateText } from '../helpers/telegram';

const DE_MEMBERS = -1001000000400;

let h: Harness;
beforeEach(async () => {
  h = await createHarness({
    register: {
      on: true,
      groups: [
        { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
        { key: 'de-members', chatId: DE_MEMBERS, country: 'DE', kind: 'members' },
      ],
      exec: [TG.amina.id, TG.bek.id],
      brief: [],
      mail: new Map(),
      owner: TG.amina.id,
      members: { dailyRequests: 10, maxAnswerTokens: 400 },
    },
  });
  h.tg.setStatus(GROUP_ID, TG.member.id, 'left');
  h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const load = (group: string): Anthropic.Message => tool('load_tools', { group });
const last = (index: number): Anthropic.ContentBlockParam[] => h.model.requests[index]!.messages.at(-1)!.content as Anthropic.ContentBlockParam[];
const cached = (index: number): string => {
  const { system, tools: sent } = h.model.requests[index]!;
  return JSON.stringify([system, (sent as Anthropic.Tool[]).filter((entry) => entry.defer_loading !== true)]);
};

describe('tools in groups', () => {
  it('loads the group its words name before the first call, with the rules beside the references', async () => {
    h.model.script(text('When?'));

    await h.send(privateText(TG.amina, 'remind me about the venue'));

    expect(h.model.requests).toHaveLength(1);
    const { messages } = h.model.requests[0]!;
    expect(messages.map((message) => message.role)).toEqual(['user', 'assistant', 'user']);
    expect(last(0)[0]).toEqual({
      type: 'tool_result',
      tool_use_id: 'toolu_words_reminders',
      content: [{ type: 'tool_reference', tool_name: 'set_reminder' }, { type: 'tool_reference', tool_name: 'list_reminders' }, { type: 'tool_reference', tool_name: 'cancel_reminder' }],
    });
    expect((last(0)[1] as Anthropic.TextBlockParam).text).toContain('Reminders: set_reminder with target "me" sends a private message');
    expect(JSON.stringify(h.model.requests[0]!.system)).not.toContain('Reminders: set_reminder');
  });

  it('runs an offered tool that was never loaded', async () => {
    h.model.script(tool('list_reminders'), text('None.'));

    await h.send(privateText(TG.amina, 'anything planned for me?'));

    expect(h.model.requests[0]!.messages).toHaveLength(1);
    const [result] = h.model.toolResults(1);
    expect(result!.is_error).toBeUndefined();
    expect(JSON.parse(result!.content as string)).toMatchObject({ reminders: [] });
  });

  it('refuses a tool that was not offered, before and after a load', async () => {
    h.model.script(tools({ name: 'ask_code', input: { question: 'how?' } }, { name: 'load_tools', input: { group: 'code' } }), tool('ask_code', { question: 'how?' }), text('No.'));

    await h.send(privateText(TG.amina, 'hello'));

    expect(h.model.toolResults(1).map((result) => result.is_error)).toEqual([true, true]);
    expect(h.model.toolResults(1)[0]!.content).toBe('{"error":"This tool is not available here."}');
    expect(h.model.toolResults(1)[1]!.content).not.toMatch(/ask_code|\bcode\b/);
    expect(h.model.toolResults(2)[0]!.content).toBe('{"error":"This tool is not available here."}');
  });

  it('gives the reason of a missing group the person may know about, and none to a person who may not', async () => {
    h.model.script(tools({ name: 'load_tools', input: { group: 'meetings' } }, { name: 'load_tools', input: { group: 'mail' } }), text('No.'), tools({ name: 'load_tools', input: { group: 'meetings' } }, { name: 'load_tools', input: { group: 'mail' } }), text('No.'));

    await h.send(privateText(TG.amina, 'hello'));
    await h.send(privateText(TG.member, 'hello'));

    const meetings = 'Meetings are not available: Google Calendar is not connected. Tell the person that leadership can connect it with /calendar. Nothing was done.';
    const errors = (index: number): string[] => h.model.toolResults(index).map((result) => (JSON.parse(result.content as string) as { error: string }).error);
    expect(errors(1)).toEqual([meetings, 'mail is not configured']);
    expect(errors(3)).toEqual([meetings, 'There is no such group. The groups are: reminders, memory, google_files, ideas, about.']);
  });

  it('takes no round of the limit for a load: a member still has both rounds after three', async () => {
    h.model.script(load('reminders'), load('memory'), load('about'), tool('list_reminders'), tool('list_reminders'), text('Nothing set.'));

    await h.send(privateText(TG.member, 'hello there'));

    expect(h.model.requests).toHaveLength(6);
    expect(h.model.toolResults(5)[0]!.is_error).toBeUndefined();
    expect(h.model.requests[5]!.tool_choice).toBeUndefined();
    expect(h.tg.lastTextTo(TG.member.id)).toContain('Nothing set.');
  });

  it('refuses the fourth load of a turn, which takes a round', async () => {
    h.model.script(load('reminders'), load('memory'), load('about'), load('google_files'), load('google_files'), load('google_files'), text('Done.'));

    await h.send(privateText(TG.member, 'hello there'));

    expect(h.model.toolResults(3)[0]!.is_error).toBeUndefined();
    expect(h.model.toolResults(4)[0]).toMatchObject({ is_error: true, content: '{"error":"At most 3 groups are loaded for one message. Answer with the tools you have."}' });
    expect(h.model.requests).toHaveLength(7);
    expect(h.model.requests[6]!.tool_choice).toEqual({ type: 'none' });
  });

  it('answers in the last call without tools after a load', async () => {
    h.model.script(load('reminders'), tool('list_reminders'), tool('list_reminders'), tools({ name: 'list_reminders', input: {} }, { name: 'load_tools', input: { group: 'memory' } }), text('That is all I found.'));

    await h.send(privateText(TG.member, 'hello there'));

    expect(h.model.requests).toHaveLength(5);
    expect(h.model.requests[4]!.tool_choice).toEqual({ type: 'none' });
    expect(h.model.requests[4]!.tools).toEqual(h.model.requests[0]!.tools);
    expect(h.model.toolResults(4).map((result) => result.is_error)).toEqual([true, true]);
    expect(h.tg.lastTextTo(TG.member.id)).toContain('That is all I found.');
  });

  it('keeps the cached part the same for two people of a tier, whatever is loaded', async () => {
    h.model.script(load('polls'), text('Hello.'), text('When?'));

    await h.send(privateText(TG.amina, 'hello'));
    await h.send(privateText(TG.bek, 'remind me about the venue'));

    expect(cached(1)).toBe(cached(0));
    expect(cached(2)).toBe(cached(0));
    expect(cached(0)).not.toContain('create_poll');
  });
});
