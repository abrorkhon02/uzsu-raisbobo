import { readFileSync, writeFileSync } from 'node:fs';
import { attachLab, type LabDriver } from '../driver';
import type { LabMessage } from '../telegram';
import { asExpected, mayAsk, measure, readCalls, type CompareRun, type Measured } from './measure';
import { COMPARE_QUESTIONS, type CompareQuestion } from './questions';

const ANSWER_MS = 180_000;
/** A question is done when nothing has moved for this long and no model call runs. */
const QUIET_MS = 3_000;
const POLL_MS = 250;
/** A run never spends more than this, whatever is asked for. */
const MOST_USD = 3;

export interface AskOptions {
  address?: string;
  calls: string;
  out: string;
  label: string;
  limitUsd?: number;
}

interface Asked extends Measured {
  seconds: number;
  answer: string;
}

async function askOne(lab: LabDriver, callsFile: string, { person, chat }: CompareQuestion, words: string): Promise<Asked> {
  const before = readCalls(readFileSync(callsFile, 'utf8')).ended.length;
  const began = Date.now();
  const sent = await lab.telegram.say(person, chat === undefined ? words : `@rais_lab_bot ${words}`, chat === undefined ? {} : { chat });
  let seen = '';
  let moved = began;
  let answers: LabMessage[] = [];
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    const { ended, running } = readCalls(readFileSync(callsFile, 'utf8'));
    answers = (await lab.telegram.messages(person, chat)).filter((message) => message.from.bot && message.id > sent.id);
    const now = JSON.stringify([ended.length, running, answers]);
    if (now !== seen) [seen, moved] = [now, Date.now()];
    const quiet = Date.now() - moved > QUIET_MS && running === 0;
    if ((quiet && ended.length > before) || Date.now() - began > ANSWER_MS) {
      return { ...measure(ended.slice(before)), seconds: (moved - began) / 1000, answer: answers.map((message) => message.text ?? '').join('\n\n') };
    }
  }
}

/** Presses Cancel on the card a question left, so that the next question starts without one. */
async function cancelCard(lab: LabDriver, { person, chat }: CompareQuestion): Promise<void> {
  const cards = (await lab.telegram.messages(person, chat)).filter((message) => message.buttons.flat().some((button) => button.text.includes('Cancel')));
  for (let left = cards.length; left > 0; left -= 1) await lab.telegram.press(person, 'Cancel', chat);
}

/** Asks every question, one after another, and writes the file anew after each. */
export async function askAll({ address, calls, out, label, limitUsd = MOST_USD }: AskOptions): Promise<CompareRun> {
  const lab = await attachLab(address);
  const { scripted } = await lab.cost();
  const run: CompareRun = { label, startedAt: new Date().toISOString(), scripted, limitUsd: Math.min(limitUsd, MOST_USD), spentUsd: 0, stopped: null, results: [] };
  const costs: number[] = [];
  const keep = (): void => writeFileSync(out, `${JSON.stringify(run, null, 2)}\n`);
  for (const question of COMPARE_QUESTIONS) {
    if (!mayAsk(costs, run.limitUsd)) {
      run.stopped = `the limit of ${run.limitUsd} USD, before ${question.id}`;
      break;
    }
    const card = question.card === undefined ? undefined : await askOne(lab, calls, question, question.card);
    const { id, person, language, tool } = question;
    const { seconds, answer, ...measured } = await askOne(lab, calls, question, question.words);
    const made = card === undefined ? {} : { card: { tools: card.tools, rounds: card.rounds, loads: card.loads, tokens: card.tokens, costUsd: card.costUsd } };
    run.results.push({ id, person, language, expected: tool, asExpected: asExpected(tool, measured), ...measured, seconds, answer, ...made });
    costs.push(measured.costUsd + (card?.costUsd ?? 0));
    run.spentUsd = costs.reduce((total, cost) => total + cost, 0);
    keep();
    process.stdout.write(`${run.results.length}/${COMPARE_QUESTIONS.length} ${id}\n`);
    await cancelCard(lab, question);
  }
  keep();
  return run;
}
