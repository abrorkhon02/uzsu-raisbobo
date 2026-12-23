import type { CompareQuestion } from './questions';

// What the two scripts of the comparison compute: the figures of one question from the model calls it caused, and the
// table of two runs.

/** One line of the call log: a call began, or it ended. It holds counts and tool names, never a word of a question. */
export type CallLine = { call: number; began: true } | ({ call: number; began: false } & ModelCall);

export interface ModelCall {
  /** An answer to a person, not a helper call (a brief, a chat summary, the code question). */
  answer: boolean;
  tools: string[];
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  costUsd: number;
  failed: boolean;
}

export interface Measured {
  /** What the model called, in order, without the loads of groups. */
  tools: string[];
  /** Calls of the answering model. */
  rounds: number;
  loads: number;
  tokens: { input: number; cacheRead: number; cacheWrite: number; output: number };
  costUsd: number;
}

export interface CompareResult extends Measured {
  id: string;
  person: string;
  language: CompareQuestion['language'];
  expected: CompareQuestion['tool'];
  /** The expected tool was called, or none where none was expected. False when the model was never asked. */
  asExpected: boolean;
  seconds: number;
  answer: string;
  /** What the message before a correction caused; it is part of the run's spend. */
  card?: Measured;
}

export interface CompareRun {
  label: string;
  startedAt: string;
  scripted: boolean;
  limitUsd: number;
  spentUsd: number;
  /** Why the run ended before its last question; null when it did not. */
  stopped: string | null;
  results: CompareResult[];
}

const LOAD_TOOLS = 'load_tools';
const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);
/** To a millionth of a dollar, so that sums compare and print as they are. */
const usd = (value: number): number => Math.round(value * 1_000_000) / 1_000_000;

/** The calls that ended, and how many are still running. */
export function readCalls(log: string): { ended: ModelCall[]; running: number } {
  // A line still being written has no end yet.
  const lines = log.split('\n').slice(0, -1).map((line) => JSON.parse(line) as CallLine);
  const ended = lines.filter((line) => !line.began);
  return { ended, running: lines.length - 2 * ended.length };
}

export function measure(calls: readonly ModelCall[]): Measured {
  const answers = calls.filter((call) => call.answer);
  const called = answers.flatMap((call) => call.tools);
  return {
    tools: called.filter((name) => name !== LOAD_TOOLS),
    rounds: answers.length,
    loads: called.filter((name) => name === LOAD_TOOLS).length,
    tokens: {
      input: sum(calls.map((call) => call.input)),
      cacheRead: sum(calls.map((call) => call.cacheRead)),
      cacheWrite: sum(calls.map((call) => call.cacheWrite)),
      output: sum(calls.map((call) => call.output)),
    },
    costUsd: usd(sum(calls.map((call) => call.costUsd))),
  };
}

export const asExpected = (expected: CompareQuestion['tool'], { tools, rounds }: Measured): boolean =>
  rounds > 0 && (expected === 'none' ? tools.length === 0 : tools.includes(expected));

/** Whether one more question as dear as the dearest so far still fits under the limit. */
export const mayAsk = (costs: readonly number[], limitUsd: number): boolean => sum(costs) + Math.max(0, ...costs) < limitUsd;

const shown = (result: CompareResult | undefined): string[] =>
  result === undefined
    ? ['not asked', '', '', '', '', '']
    : [
        `${result.asExpected ? 'ok' : 'NO'} ${result.tools.join('+') || 'none'}`,
        String(result.rounds),
        String(result.loads),
        String(result.tokens.input + result.tokens.cacheRead + result.tokens.cacheWrite),
        result.costUsd.toFixed(4),
        result.seconds.toFixed(1),
      ];

function totals({ results }: CompareRun): string[] {
  const all = (pick: (result: CompareResult) => number): number => sum(results.map(pick));
  return [
    `${results.filter((result) => result.asExpected).length}/${results.length} ok`,
    String(all((result) => result.rounds)),
    String(all((result) => result.loads)),
    String(all(({ tokens }) => tokens.input + tokens.cacheRead + tokens.cacheWrite)),
    all((result) => result.costUsd).toFixed(4),
    all((result) => result.seconds).toFixed(1),
  ];
}

/** Two runs side by side, one line for each question of either. "read" is every token sent, from the cache or not. */
export function compareTable(before: CompareRun, after: CompareRun): string {
  const ids = [...new Set([...before.results, ...after.results].map((result) => result.id))];
  const of = (run: CompareRun, id: string): CompareResult | undefined => run.results.find((result) => result.id === id);
  const columns = (label: string): string[] => [label, 'rounds', 'loads', 'read', 'USD', 's'];
  const rows = [
    ['question', 'expected', ...columns(before.label), ...columns(after.label)],
    ...ids.map((id) => [id, (of(before, id) ?? of(after, id))!.expected, ...shown(of(before, id)), ...shown(of(after, id))]),
    ['total', '', ...totals(before), ...totals(after)],
  ];
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => row[column]!.length)));
  const lines = rows.map((row) => row.map((cell, column) => cell.padEnd(widths[column]!)).join('  ').trimEnd());
  const stops = [before, after].flatMap((run) => (run.stopped === null ? [] : [`${run.label} stopped early: ${run.stopped}`]));
  return [...lines, ...stops].join('\n');
}
