import { InlineKeyboard } from 'grammy';
import { readableDate } from '../clock';
import { escapeHtml } from '../text';
import { entry, fitted } from './cardText';
import { caseLines, COUNTRY_LABELS, feedbackCopy as copy, KIND_LABELS, STATE_LABELS } from './copy';
import { isClosed } from './steps';
import type { CaseEvent, CaseSummary, Push, SenderCase } from './types';

// What the sender of a case reads: never who its readers are, whom it concerns, or that readers keep notes.

const { buttons } = copy;

/** What brought the case where it stands, with the result or the reason; undefined while nobody moved it. */
export const stateEvent = ({ status, events }: Pick<SenderCase, 'status' | 'events'>): CaseEvent | undefined => events.findLast((event) => event.to === status);

/** The card of a case for its sender, in HTML. */
export function senderCard({ kind, country, reference, anonymous, submittedOn, body, status, events }: SenderCase): string {
  const on = readableDate(submittedOn);
  const state = stateEvent({ status, events });
  const entries = events.flatMap((event) => {
    if (event.kind === 'SENDER_ADDITION') return [entry(copy.addedByYou(readableDate(event.on)), event.text)];
    return event.kind === 'PUBLIC_REPLY' ? [replyIn(event)] : [];
  });
  return fitted(
    [
      `<b>${KIND_LABELS[kind]}</b> · ${COUNTRY_LABELS[country]} · ${reference}\n${anonymous ? `${copy.anonymous}, ${on}` : copy.sentOn(on)}`,
      escapeHtml(body),
      entry(STATE_LABELS[status], state?.text ?? null),
    ],
    [entries],
  );
}

/** What is new in a case of a named sender: a new state it still has, with the result or the reason, and the replies. Null when nothing is. */
export function newsOf({ reference, status, events }: Push): string | null {
  const state = stateEvent({ status, events });
  const replies = events.filter((event) => event.kind === 'PUBLIC_REPLY').map(replyIn);
  if (state === undefined && replies.length === 0) return null;
  return fitted([caseLines.news(reference), ...(state === undefined ? [] : [entry(STATE_LABELS[status], state.text)])], [replies]);
}

const replyIn = ({ on, text }: CaseEvent): string => entry(copy.replyFromTeam(readableDate(on)), text);

const ACTIONS = ['mine', 'open', 'add', 'withdraw', 'sure', 'keep', 'close'] as const;
type SenderAction = (typeof ACTIONS)[number];
/** `proof` is the reference of a named case or the id under which Rais holds the key of an anonymous one, never the key. */
const press = (action: SenderAction, proof?: string): string => (proof === undefined ? `fs:${action}` : `fs:${action}:${proof}`);
const PRESS = /^fs:([a-z]+)(?::([\w-]+))?$/;

/** What a press on a button of a sender asks for; null when it is none of them. */
export function senderPressOf(data: string): { action: SenderAction; proof: string | null } | null {
  const [, name, proof] = PRESS.exec(data) ?? [];
  const action = ACTIONS.find((known) => known === name);
  return action === undefined ? null : { action, proof: proof ?? null };
}

export const mineKeyboard = (): InlineKeyboard => new InlineKeyboard().text(buttons.myCases, press('mine'));

export const openKeyboard = (reference: string): InlineKeyboard => new InlineKeyboard().text(buttons.open, press('open', reference));

export function listKeyboard(cases: readonly CaseSummary[]): InlineKeyboard {
  const keyboard = new InlineKeyboard();
  for (const { reference, kind, status } of cases) keyboard.text(`${reference} · ${KIND_LABELS[kind]} · ${STATE_LABELS[status]}`, press('open', reference)).row();
  return keyboard.text(buttons.close, press('close'));
}

/** `asksWithdrawal`: the case is withdrawn by one more press only. */
export function senderKeyboard({ status }: CaseSummary, proof: string, asksWithdrawal: boolean): InlineKeyboard {
  const keyboard = new InlineKeyboard();
  if (!isClosed(status)) {
    if (asksWithdrawal) keyboard.text(buttons.withdrawNow, press('sure', proof)).text(buttons.keep, press('keep', proof)).row();
    else keyboard.text(buttons.add, press('add', proof)).text(buttons.withdraw, press('withdraw', proof)).row();
  }
  return keyboard.text(buttons.close, press('close', proof));
}
