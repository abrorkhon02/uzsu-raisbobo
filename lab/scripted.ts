import type Anthropic from '@anthropic-ai/sdk';
import { CHECK_FIRST } from '../src/model/unchecked';
import type { ModelClient } from '../src/model/client';
import type { Transcriber } from '../src/model/transcribe';
import { STRUCTURE_ROLES_TOOL } from '../src/structure/roles';
import { text, tool } from '../tests/helpers/fakeModel';
import { dayAt } from './world/dates';

// The model of a scripted run: the same rules every time, no key, no cost. A word in the question picks the answer.

const SHORT = 'The next leadership call is tomorrow at 19:00. Anora leads it, and the festival budget is the first point.';

const LONG = `## Spring Festival: where things stand

The hall is booked and the programme is almost fixed. Three points still need a decision this week.

| Area | Who | Cost | State |
| --- | --- | --- | --- |
| Hall 2 | Bahrom | 2,600 EUR | Contract signed |
| Food for 350 people | Nilufar | 2,275 EUR | Offer in writing expected |
| Sound and light | Madina | 1,450 EUR | Offer A chosen |
| Artists | Kamola | 900 EUR | Band confirmed |
| Posters and flyers | Madina | 109 EUR | Draft ready |

### What is decided

- Doors open at 16:00, the evening ends at 22:00.
- Tickets cost 12 EUR for members and 15 EUR for guests.
- Two members from the UK play for 15 minutes before dinner.

### What is open

1. The permit for the courtyard needs a site plan. The hall sends it.
2. The second sponsor answers by the end of the week.
3. Eleven more volunteers are needed, above all for the children's corner.

### Where to read more

- [Welcome guide for new members](https://uzsu.notion.site/1ab00000-0000-4000-8000-000000000002)
- [Task OPS-1](https://linear.app/lab-example/issue/OPS-1)

The budget leaves 640 EUR for surprises. Without the second sponsor it is 140 EUR, so the light show depends on that answer. Bahrom keeps the numbers on the plan page and changes them the same day a new offer arrives.`;

type Params = Anthropic.MessageCreateParamsNonStreaming;

function blocksOf(message: Anthropic.MessageParam | undefined): readonly Anthropic.ContentBlockParam[] {
  if (message === undefined) return [];
  return typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content;
}

const lastText = (message: Anthropic.MessageParam | undefined): string => blocksOf(message).findLast((block) => block.type === 'text')?.text ?? '';

const isLoad = (message: Anthropic.MessageParam | undefined): boolean =>
  blocksOf(message).some((block) => block.type === 'tool_result' && Array.isArray(block.content) && block.content.some((part) => part.type === 'tool_reference'));

/** The request as it was before its groups of tools were loaded, without the system messages of their rules: the script answers the question, never a load. */
function withoutLoads(params: Params): Params {
  let messages = params.messages.filter((message) => message.role !== 'system');
  while (isLoad(messages.at(-1))) messages = messages.slice(0, -2);
  return { ...params, messages };
}

/** The words of the person: the last text of the last message they sent. An answer the app sent back is given again. */
function questionOf(params: Params): string {
  const last = lastText(params.messages.at(-1));
  return last === CHECK_FIRST ? questionOf(withoutLoads({ ...params, messages: params.messages.slice(0, -2) })) : last;
}

function answer(params: Params): Anthropic.Message {
  if (params.tool_choice?.type === 'tool' && params.tool_choice.name === STRUCTURE_ROLES_TOOL) {
    const role = (name: string, team: string, title: string, level: string) => ({ name, branch: 'DE', team, role: title, level, toConfirm: false });
    return tool(STRUCTURE_ROLES_TOOL, {
      roles: [role('Anora Labzoda', 'leadership', 'Chairperson', 'chairperson'), role('Jahon Sinovov', 'it', 'Head of IT', 'executive'), role('Bahrom Mashqov', 'operations', 'Operations officer', 'officer'), role('Sardor Taxminov', 'it', 'IT officer', 'officer')],
    });
  }
  const result = blocksOf(params.messages.at(-1)).find((block) => block.type === 'tool_result');
  if (result !== undefined) return text(result.is_error === true ? 'That did not work, nothing was changed.' : 'The task is ready. Check it and confirm.');
  const question = questionOf(params);
  if (/\bfail\b/i.test(question)) throw new Error('the scripted model was asked to fail');
  if (/\blong\b/i.test(question)) return text(LONG);
  if (/\bask\b/i.test(question)) return tool('ask_people', { text: 'Does this hall plan work for the Spring Festival?', people: ['Malika', 'Bahrom Mashqov'] });
  if (/\btask\b/i.test(question)) {
    if (params.tools?.some((each) => 'name' in each && each.name === 'create_issue') !== true) return text('Tasks can only be made by the team. Write to the operations team and they will add it.');
    return tool('create_issue', { team: 'OPS', title: 'Ask the hall for a site plan', description: 'The permit office needs it for the courtyard.', due_date: dayAt(new Date(), 5), priority: 'high' });
  }
  return text(SHORT);
}

export const scriptedModel: ModelClient = {
  createMessage: (params) => new Promise((resolve) => resolve({ ...answer(withoutLoads(params)), model: params.model })),
};

/** Stands in for the speech service when there is no key: every recording says the same. */
export const scriptedTranscriber: Transcriber = () => Promise.resolve({ text: 'When is the next leadership call?', seconds: 3 });
