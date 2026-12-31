import type { Readable } from 'node:stream';
import type { Tier } from '../access';
import { takeSlot, type AnswerTurnDeps, type SlotClaim } from '../bot/answerTurn';
import { claimVoiceSlot, hearAudio, memberVoiceGate, precheckVoice, type VoiceAsker, type VoiceRefusal } from '../bot/voice';
import { MAX_VOICE_SECONDS } from '../model/transcribe';
import type { ConversationId } from '../store/types';
import type { Closed } from './conversations';
import { readBody } from './rawBody';

/** How long a transcript, and the request slot taken for it, wait for the send of the same client id. */
export const VOICE_WAIT_MS = 10 * 60 * 1000;
/** Largest recording taken from the page: 300 seconds at 128 kbit/s are 4.8 MB. */
export const MAX_WEB_VOICE_BYTES = 6 * 1024 * 1024;
/** Recordings read or transcribed at once, for everyone together; one person has at most one. */
export const VOICES_AT_ONCE = 8;

/** Why the page's recording was not heard. */
export type WebVoiceRefusal = 'off' | 'too_big' | 'too_long' | 'capped' | 'budget' | 'empty' | 'language' | 'unavailable' | 'failed';

const REASONS: Readonly<Record<VoiceRefusal, WebVoiceRefusal>> = {
  off: 'off',
  size: 'too_big',
  duration: 'too_long',
  cap: 'capped',
  held: 'budget',
  spent: 'budget',
  empty: 'empty',
  language: 'language',
  unavailable: 'unavailable',
  failed: 'failed',
};

const ascii = (head: Buffer, from: number, to: number): string => head.toString('latin1', from, to);

/** The recorded types taken, each with the file name the transcriber gets and the mark its first bytes carry. */
const TYPES: Readonly<Record<string, { filename: string; matches: (head: Buffer) => boolean }>> = {
  'audio/webm': { filename: 'voice.webm', matches: (head) => ascii(head, 0, 4) === '\x1a\x45\xdf\xa3' },
  'audio/mp4': { filename: 'voice.m4a', matches: (head) => ascii(head, 4, 8) === 'ftyp' },
  'audio/ogg': { filename: 'voice.ogg', matches: (head) => ascii(head, 0, 4) === 'OggS' },
};

/** One recording as the request declares it. */
export interface VoiceInput {
  contentType: string | undefined;
  contentLength: string | undefined;
  /** The client id of the message, the one its send will carry. */
  clientId: string | undefined;
  /** The type the page recorded in; parameters such as the codec are ignored. */
  type: string | undefined;
  /** The conversation the recording is for; absent for the main chat and for a conversation not started yet. */
  conversation?: string | undefined;
  body: Readable;
}

/** What a recording came to. */
export type VoiceOutcome =
  | { kind: 'ok'; body: { state: 'heard'; transcript: string } }
  | { kind: 'voice_refused'; reason: WebVoiceRefusal; bytes: number }
  /** The member's daily requests are used up. */
  | { kind: 'limit' }
  | Closed
  | { kind: 'details' }
  | { kind: 'limited' }
  | { kind: 'bad_request'; status: 400 | 411 | 415 };

interface Entry {
  /** The conversation it was spoken for: only a send in that one asks with it. */
  conversationId: ConversationId;
  /** The day's request slot of the message, taken for the transcription and carried on by the send. */
  claim: SlotClaim;
  /** What was heard, or a refusal another try would only pay for again; undefined until then. */
  final: Extract<VoiceOutcome, { kind: 'ok' | 'voice_refused' }> | undefined;
  /** The reading and transcription going on; null in the end when the body broke off. */
  running: Promise<VoiceOutcome | null> | undefined;
  /** From when the entry is gone. */
  until: number;
}

/** Transcripts waiting for their send: in memory only, found by the person and the client id together. */
export class HeldVoices {
  private readonly entries = new Map<string, Entry>();
  private readonly active = new Set<number>();

  constructor(private readonly now: () => number) {}

  /** The transcript the person's message waits with and the request slot it holds; null when there is none, it is gone, it is another person's or was spoken for another conversation. */
  heard(userId: number, conversationId: ConversationId, clientId: string): { transcript: string; claim: SlotClaim } | null {
    this.prune();
    const entry = this.entries.get(`${userId}:${clientId}`);
    return entry?.final?.kind === 'ok' && entry.conversationId === conversationId ? { transcript: entry.final.body.transcript, claim: entry.claim } : null;
  }

  /** Lets go of the transcript this message waits with. */
  letGo(userId: number, clientId: string): void {
    this.entries.delete(`${userId}:${clientId}`);
  }

  /**
   * Runs `hear` for a message, once: a second call for the same message gets what the first one came to, also while it
   * is still running, unless its body broke off. Nothing runs while the person has another recording in work or
   * VOICES_AT_ONCE are. A message heard anew keeps `sent`, the claim its send already holds. The same message for
   * another conversation is a different request.
   */
  async hear(userId: number, conversationId: ConversationId, clientId: string, sent: SlotClaim | undefined, hear: (claim: SlotClaim) => Promise<VoiceOutcome | null>): Promise<VoiceOutcome> {
    const key = `${userId}:${clientId}`;
    for (;;) {
      this.prune();
      const entry = this.entries.get(key);
      if (entry !== undefined && entry.conversationId !== conversationId) return { kind: 'bad_request', status: 400 };
      if (entry?.final !== undefined) return entry.final;
      if (entry?.running === undefined) return this.run(userId, key, entry ?? { conversationId, claim: sent ?? { counted: false }, final: undefined, running: undefined, until: Infinity }, hear);
      const outcome = await entry.running;
      if (outcome !== null) return outcome;
    }
  }

  private async run(userId: number, key: string, entry: Entry, hear: (claim: SlotClaim) => Promise<VoiceOutcome | null>): Promise<VoiceOutcome> {
    if (this.active.has(userId) || this.active.size >= VOICES_AT_ONCE) return { kind: 'busy' };
    this.active.add(userId);
    this.entries.set(key, entry);
    entry.until = Infinity;
    entry.running = hear(entry.claim);
    try {
      const outcome = await entry.running;
      if (outcome?.kind === 'ok' || (outcome?.kind === 'voice_refused' && (outcome.reason === 'too_long' || outcome.reason === 'empty'))) entry.final = outcome;
      return outcome ?? { kind: 'bad_request', status: 400 };
    } finally {
      this.active.delete(userId);
      entry.running = undefined;
      // Without a transcript the entry stays only for the slot it took, so another try takes no second one.
      entry.until = entry.final !== undefined || entry.claim.counted ? this.now() + VOICE_WAIT_MS : 0;
      this.prune();
      // The timer frees the memory when no later call does; the clock alone decides whether a transcript is gone.
      setTimeout(() => this.prune(), VOICE_WAIT_MS + 1000).unref();
    }
  }

  private prune(): void {
    const now = this.now();
    for (const [key, entry] of this.entries) if (entry.until <= now) this.entries.delete(key);
  }
}

export interface VoiceCallDeps {
  answer: Pick<AnswerTurnDeps, 'access' | 'details' | 'assistant' | 'store' | 'clock' | 'logger' | 'spend' | 'transcribe'>;
  voices: HeldVoices;
  /** The conversation the recording is for; `closed` tells why the person may not write in it, or null when they may. */
  conversation: { id: ConversationId; closed: () => Promise<Closed | null> };
  /** Counts this call; false once the person is over the limit. */
  mayCall: () => boolean;
  isClientId: (value: string) => boolean;
  /** The request slot a send of this client id already holds. */
  sentClaim: (clientId: string) => SlotClaim | undefined;
}

/**
 * One recording for the send of the same client id, from a user already verified from initData, heard under the checks,
 * caps and booking of a Telegram voice message. Everything the headers and a look at the caps can decide is decided
 * before the body is read. The length is never taken from the page: the longest one is reserved, what the transcriber
 * reports is booked, and a longer recording is refused after that. The tier is read again once the body is there, right
 * before the transcription.
 */
export async function voiceCall(deps: VoiceCallDeps, userId: number, input: VoiceInput): Promise<VoiceOutcome> {
  const { answer } = deps;
  const { kind } = await answer.access.tier(userId, { fresh: true });
  if (kind === 'none') return { kind: 'refused' };
  const closed = await deps.conversation.closed();
  if (closed !== null) return closed;
  if (await answer.details.owes(userId)) return { kind: 'details' };
  if (!deps.mayCall()) return { kind: 'limited' };

  const { clientId, contentLength } = input;
  if (baseType(input.contentType) !== 'application/octet-stream') return { kind: 'bad_request', status: 415 };
  if (contentLength === undefined) return { kind: 'bad_request', status: 411 };
  const mimeType = baseType(input.type) ?? '';
  const type = Object.hasOwn(TYPES, mimeType) ? TYPES[mimeType] : undefined;
  if (type === undefined || clientId === undefined || !deps.isClientId(clientId) || !/^\d+$/.test(contentLength)) return { kind: 'bad_request', status: 400 };
  const length = Number(contentLength);

  return deps.voices.hear(userId, deps.conversation.id, clientId, deps.sentClaim(clientId), async (claim) => {
    const refused = (refusal: VoiceRefusal): VoiceOutcome => ({ kind: 'voice_refused', reason: REASONS[refusal], bytes: length });
    const declared = { bytes: length, maxBytes: MAX_WEB_VOICE_BYTES, seconds: MAX_VOICE_SECONDS };
    const { gate: early } = askerOf(answer, userId, kind, claim);
    const refusal = await precheckVoice(declared, early, answer);
    if (refusal !== null) return refused(refusal);
    if (early !== undefined && !claim.counted && (await answer.assistant.memberCapReached(userId))) return { kind: 'limit' };

    const bytes = await readBody(input.body, length, (head) => (type.matches(head) ? null : 'wrong'));
    if (bytes === null) return null;
    if (bytes === 'wrong' || !type.matches(bytes)) return { kind: 'bad_request', status: 400 };

    const now = (await answer.access.tier(userId, { fresh: true })).kind;
    if (now === 'none') return { kind: 'refused' };
    const who = askerOf(answer, userId, now, claim);
    const slot = await claimVoiceSlot(who.gate, answer.logger);
    if (slot === 'failed') return refused('failed');
    if (slot !== 'counted') return { kind: 'limit' };
    const heard = await hearAudio({ bytes, filename: type.filename, mimeType }, MAX_VOICE_SECONDS, who, answer, { strictLength: true });
    return 'refused' in heard ? refused(heard.refused) : { kind: 'ok', body: { state: 'heard', transcript: heard.transcript } };
  });
}

/** The pool and the caps of a tier. The slot already in `claim` is not taken again, and Telegram's one-time over-cap notice stays unused. */
function askerOf(answer: VoiceCallDeps['answer'], userId: number, tier: Exclude<Tier['kind'], 'none'>, claim: SlotClaim): VoiceAsker {
  if (tier === 'exec') return { pool: 'exec', userId };
  const gate = memberVoiceGate(answer, userId, () => takeSlot(answer.assistant, userId, claim));
  return { pool: 'member', userId, gate };
}

/** A media type without its parameters. */
function baseType(header: string | undefined): string | undefined {
  return header?.split(';')[0]?.trim().toLowerCase();
}
