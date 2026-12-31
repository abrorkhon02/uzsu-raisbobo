import type { Api } from 'grammy';
import type { Message } from 'grammy/types';
import { line } from '../copy';
import { MAX_MESSAGE_CHARS } from '../assistant';
import { berlinDate, type Clock } from '../clock';
import { logError, type Logger } from '../logger';
import { MAX_VIDEO_BYTES, MAX_VOICE_BYTES, MAX_VOICE_SECONDS, MEMBER_VOICE_PER_DAY, STT_MODEL, SttIndeterminate, SttOtherLanguage, SttOverloaded, SttStopped, SttTooLong, isSttOutage, sttCostMicroUsd, voiceReservationSeconds, type Audio, type Transcriber, type Transcript } from '../model/transcribe';
import type { SpendLedger } from '../model/spend';
import type { MemberRequestOutcome, SpendPool, Store } from '../store/types';
import { truncate, type Pick as PickLine } from '../text';
import { DownloadTooLarge, isForwarded, isUploadedVideo, type FileFetcher } from './attachments';

/** The parts of a message that can carry a voice recording. */
type VoiceBearer = Partial<Pick<Message, 'voice' | 'audio' | 'video_note' | 'video' | 'document' | 'animation'>>;

/** A recording a message carries, before it is downloaded. `size` is Telegram's own figure, when it gives one. */
export interface VoiceCandidate {
  fileId: string;
  size: number | undefined;
  /** Length in seconds, as Telegram reports it; undefined when unknown (a video sent as a file). */
  duration: number | undefined;
  filename: string;
  mimeType: string;
  /** What it is; picks the over-limit line. */
  kind: 'voice' | 'audio' | 'note' | 'video';
  /** Largest file accepted, in bytes: 10 MiB for voice, audio and round video notes, 20 MiB for videos. */
  maxBytes: number;
  /** The recording is in the message this one replies to, not in the message itself. */
  replied?: true;
  /** The replied-to message is a forward: the recording is another person's whatever `from` says. */
  forwarded?: true;
  /** For a replied-to recording: who sent it, as Telegram names them. */
  sender?: { id: number; name: string };
}

/** The recording of a message: a voice message, an audio message, a round video note, a video or a video file. Null for a message with none. */
export function voiceOf(message: VoiceBearer): VoiceCandidate | null {
  // Telegram sends an animation with a document field too; it is not a recording.
  if (message.animation !== undefined) return null;
  if (message.voice !== undefined) {
    const { file_id, file_size, duration, mime_type } = message.voice;
    return { fileId: file_id, size: file_size, duration, kind: 'voice', filename: 'voice.ogg', mimeType: mime_type ?? 'audio/ogg', maxBytes: MAX_VOICE_BYTES };
  }
  if (message.audio !== undefined) {
    const { file_id, file_size, duration, mime_type, file_name } = message.audio;
    return { fileId: file_id, size: file_size, duration, kind: 'audio', filename: file_name ?? 'audio.mp3', mimeType: mime_type ?? 'audio/mpeg', maxBytes: MAX_VOICE_BYTES };
  }
  if (message.video_note !== undefined) {
    const { file_id, file_size, duration } = message.video_note;
    return { fileId: file_id, size: file_size, duration, kind: 'note', filename: 'video.mp4', mimeType: 'video/mp4', maxBytes: MAX_VOICE_BYTES };
  }
  if (message.video !== undefined) {
    const { file_id, file_size, duration, mime_type, file_name } = message.video;
    return { kind: 'video', fileId: file_id, size: file_size, duration, filename: file_name ?? 'video.mp4', mimeType: mime_type ?? 'video/mp4', maxBytes: MAX_VIDEO_BYTES };
  }
  if (message.document !== undefined && isUploadedVideo(message)) {
    const { file_id, file_size, mime_type, file_name } = message.document;
    return { kind: 'video', fileId: file_id, size: file_size, duration: undefined, filename: file_name ?? 'video.mp4', mimeType: mime_type ?? 'video/mp4', maxBytes: MAX_VIDEO_BYTES };
  }
  return null;
}

/** Whether a message carries a recording, so its caption is the question. */
export function carriesVoice(message: VoiceBearer): boolean {
  return voiceOf(message) !== null;
}

/**
 * The recording to answer with: the one in the message itself, else the one
 * in the message it replies to, marked `replied`. A message with its own file
 * (a photo or a document) takes no replied-to recording.
 */
export function requestVoice(message: Message, ownFile: boolean): VoiceCandidate | null {
  const own = voiceOf(message);
  if (own !== null) return own;
  if (ownFile || message.reply_to_message === undefined) return null;
  const replied = voiceOf(message.reply_to_message);
  if (replied === null) return null;
  const reply = message.reply_to_message;
  const forwarded = isForwarded(reply);
  const from = reply.from;
  return { ...replied, replied: true, ...(forwarded ? { forwarded: true as const } : {}), ...(from === undefined ? {} : { sender: { id: from.id, name: from.first_name } }) };
}

/** The daily voice and request caps of a member; absent for an exec. */
export interface VoiceGate {
  /**
   * Claims the member's daily request slot for the turn before anything is
   * downloaded, so a turn the cap refuses never pays for a transcription.
   * The turn's answer then does not claim it again.
   */
  claimRequest(): Promise<MemberRequestOutcome | 'failed'>;
  /** Whether today's voice cap is used up; counts nothing. */
  capped(): Promise<boolean>;
  /** Counts one voice message; false when the cap is used up. */
  take(): Promise<boolean>;
}

/** Whose recording it is: the spend pool that pays, and a member's caps. */
export interface VoiceAsker {
  pool: SpendPool;
  userId: number;
  gate?: VoiceGate;
}

/** What a transcription needs, wherever the recording comes from. */
export interface HearDeps {
  /** Absent without an ElevenLabs key. */
  transcribe?: Transcriber | undefined;
  spend: SpendLedger;
  logger: Logger;
}

export interface VoiceDeps extends HearDeps {
  api: Pick<Api, 'getFile'>;
  fetchFile: FileFetcher;
  pick: PickLine;
}

/**
 * Why a recording was not heard: no transcriber, over the size or the length, the member's daily voice cap, the budget
 * held by calls in flight or spent, no speech in it, another language that cannot be heard just now, the engine or its
 * credits gone, or a failure.
 */
export type VoiceRefusal = 'off' | 'size' | 'duration' | 'cap' | 'held' | 'spent' | 'empty' | 'language' | 'unavailable' | 'failed';

/** The transcript of a recording, or the fixed line to send instead; no model call follows a line. */
export type Heard = { transcript: string } | { line: string } | { overCap: true };

/** A member's daily voice cap, over the store, and the caller's claim of the daily request slot. */
export function memberVoiceGate(deps: { store: Pick<Store, 'memberVoiceUsed' | 'takeMemberVoice'>; clock: Clock }, userId: number, claimRequest: VoiceGate['claimRequest']): VoiceGate {
  const day = (): string => berlinDate(deps.clock());
  return {
    claimRequest,
    capped: async () => (await deps.store.memberVoiceUsed(userId, day())) >= MEMBER_VOICE_PER_DAY,
    take: () => deps.store.takeMemberVoice(userId, day(), MEMBER_VOICE_PER_DAY),
  };
}

function refuse(logger: Logger, reason: 'duration' | 'size' | 'cap' | 'language', extra: Record<string, number>): VoiceRefusal {
  logger.info({ event: 'voice_refused', reason, ...extra }, 'voice refused');
  return reason;
}

/** Refuses what can be refused before a recording is fetched, counting nothing; null when it may go on. `bytes` and `seconds` are what is declared. */
export async function precheckVoice(recording: { bytes: number | undefined; maxBytes: number; seconds: number }, gate: VoiceGate | undefined, deps: HearDeps): Promise<VoiceRefusal | null> {
  const { bytes, maxBytes, seconds } = recording;
  if (deps.transcribe === undefined) return 'off';
  // Asked even with a fallback, which reads the recording then: the one who is told of outages hears of it here.
  if (deps.transcribe.down?.() === true && deps.transcribe.fallback === undefined) return 'unavailable';
  if (bytes !== undefined && bytes > maxBytes) return refuse(deps.logger, 'size', { bytes });
  if (seconds > MAX_VOICE_SECONDS) return refuse(deps.logger, 'duration', { seconds });
  if (gate !== undefined && (await peekCapped(gate, deps.logger))) return refuse(deps.logger, 'cap', { seconds });
  return null;
}

/** Claims the turn's request slot; `counted` for someone without a cap. A store failure is `failed`, never a free turn. */
export async function claimVoiceSlot(gate: VoiceGate | undefined, logger: Logger): Promise<MemberRequestOutcome | 'failed'> {
  if (gate === undefined) return 'counted';
  try {
    return await gate.claimRequest();
  } catch (error) {
    logError(logger, error, 'member_cap_failed');
    return 'failed';
  }
}

/**
 * Has a recording transcribed, whose request slot is already claimed: counts it against the member's voice cap,
 * reserves the cost of `seconds` and books the cost of the length the transcriber reports (nothing for a free one).
 * What the transcriber cannot read goes once to its `fallback`, under the same booking. With `strictLength` a
 * reported length over the limit is refused after it is booked, for a recording whose length nobody declared. Logs
 * carry the event, seconds, bytes and the keyterm count only, never audio or text.
 */
export async function hearAudio(audio: Audio, seconds: number, who: VoiceAsker, deps: HearDeps, options: { strictLength?: boolean } = {}): Promise<{ transcript: string } | { refused: VoiceRefusal }> {
  const { logger, transcribe } = deps;
  if (transcribe === undefined) return { refused: 'off' };
  if (who.gate !== undefined) {
    let taken: boolean;
    try {
      taken = await who.gate.take();
    } catch (error) {
      logError(logger, error, 'voice_cap_failed');
      return { refused: 'failed' };
    }
    if (!taken) return { refused: refuse(logger, 'cap', { seconds }) };
  }

  const size = audio.bytes.byteLength;
  let read = await readBy(transcribe, audio, seconds, who, deps);
  let handover: Handover | undefined;
  if ('failure' in read && transcribe.fallback !== undefined) {
    const first = read;
    handover = first.failure;
    read = await readBy(transcribe.fallback, audio, seconds, who, deps, handover);
    if ('refused' in read) {
      // Another language that the key, its credits or the budget keep from being heard gets its own line; a failed
      // engine with a spent budget keeps the engine's. A recording too long for the first engine gets the fallback's refusal as it is.
      if (handover === 'language' && (read.refused === 'spent' || read.refused === 'unavailable')) return { refused: refuse(logger, 'language', { seconds }) };
      if (handover !== 'language' && handover !== 'length' && read.refused === 'spent') return { refused: first.refused };
    }
  }
  if ('refused' in read) return { refused: read.refused === 'language' ? refuse(logger, 'language', { seconds }) : read.refused };
  const { heard } = read;
  const { engine, language, workMs } = heard;
  logger.info({ event: 'voice_read', seconds: heard.seconds ?? seconds, bytes: size, keyterms: heard.keytermCount ?? 0, engine: engine ?? 'elevenlabs', language, workMs, handover }, 'voice read');
  if (options.strictLength === true && heard.seconds !== undefined && heard.seconds > MAX_VOICE_SECONDS) return { refused: refuse(logger, 'duration', { seconds: heard.seconds }) };
  const transcript = heard.text.trim();
  if (transcript === '') return { refused: 'empty' };
  return { transcript: truncate(transcript, MAX_MESSAGE_CHARS) };
}

/** Why a recording goes on to the fallback. */
type Handover = 'language' | 'engine_failed' | 'engine_busy' | 'length';

/**
 * Has one transcriber read a recording: reserves the cost first and books it, unless the transcriber is free. `failure`
 * is set when the transcriber was called and gave nothing, which is what a fallback takes over from; an engine stopped
 * while shutting down gives nothing without `failure`.
 */
async function readBy(transcribe: Transcriber, audio: Audio, seconds: number, who: VoiceAsker, deps: HearDeps, handover?: Handover): Promise<{ heard: Transcript } | { refused: VoiceRefusal; failure: Handover } | { refused: VoiceRefusal }> {
  const { logger, spend } = deps;
  const paid = transcribe.free === true ? null : await reserveVoice(seconds, (transcribe.keytermCount ?? 0) > 0, who, spend);
  if (paid !== null && 'refused' in paid) return paid;
  let heard: Transcript;
  try {
    heard = await transcribe(audio);
  } catch (error) {
    // The call may have been billed without an answer: book the whole reservation rather than nothing.
    if (error instanceof SttIndeterminate) await paid?.book(sttCostMicroUsd(seconds, error.keytermsSent));
    paid?.release();
    if (error instanceof SttOtherLanguage) return { refused: 'language', failure: 'language' };
    if (error instanceof SttTooLong) return { refused: 'failed', failure: 'length' };
    // The engine was stopped while shutting down: nothing failed and the recording does not go to the fallback.
    if (error instanceof SttStopped) {
      logger.info({ event: 'voice_transcribe_stopped' }, 'speech engine stopped while reading');
      return { refused: 'unavailable' };
    }
    logError(logger, error, 'voice_transcribe_failed', handover === undefined ? {} : { reason: handover });
    return { refused: isSttOutage(error) ? 'unavailable' : 'failed', failure: error instanceof SttOverloaded ? 'engine_busy' : 'engine_failed' };
  }
  // The audio is billed once it was read, whatever the text turned out to be: by the length the API reports, else by the bound.
  // The price is the one of the request that was read, as that call reports it.
  await paid?.book(sttCostMicroUsd(heard.seconds ?? seconds, heard.withKeyterms === true));
  paid?.release();
  return { heard };
}

/** Holds the price of a paid transcription in the asker's pool; `book` stores what it cost. */
async function reserveVoice(seconds: number, withKeyterms: boolean, who: VoiceAsker, spend: SpendLedger): Promise<{ refused: 'failed' | 'held' | 'spent' } | { book: (costMicroUsd: number) => Promise<boolean>; release: () => void }> {
  const maxCost = sttCostMicroUsd(seconds, withKeyterms);
  if (!(await spend.flush(who.pool))) return { refused: 'failed' };
  const reservation = await spend.reserve(who.pool, maxCost);
  if (reservation === 'held' || reservation === 'spent') return { refused: reservation };
  return {
    book: (costMicroUsd) =>
      spend.record({
        at: reservation.at,
        pool: who.pool,
        telegramUserId: who.userId,
        model: STT_MODEL,
        inputTokens: 0,
        outputTokens: 0,
        cacheWriteTokens: 0,
        cacheReadTokens: 0,
        costMicroUsd,
      }),
    release: () => reservation.release(),
  };
}

/** The fixed line the private chat and the groups send for a recording that was not heard. */
function refusalLine(refusal: VoiceRefusal, kind: VoiceCandidate['kind'], pool: SpendPool, pick: PickLine): string {
  switch (refusal) {
    case 'off':
      return line('voiceOff', pick);
    case 'size':
      return line(kind === 'video' ? 'videoTooBig' : 'voiceTooBig', pick);
    case 'duration':
      return line(kind === 'video' ? 'videoTooLong' : 'voiceTooLong', pick);
    case 'cap':
      return line('voiceCapped', pick);
    case 'held':
      return line('budgetHeld', pick);
    case 'spent':
      return line(pool === 'member' ? 'memberBudgetReached' : 'budgetReached', pick);
    case 'empty':
      return line('voiceEmpty', pick);
    case 'language':
      return line('voiceOtherLanguage', pick);
    case 'unavailable':
      return line('voiceUnavailable', pick);
    case 'failed':
      return line('voiceFailed', pick);
  }
}

/**
 * Hears a recording Telegram holds: checks the limits, claims the member's
 * request slot, downloads the recording and has it transcribed. Everything
 * that can be refused is refused before the download. The size cap is hard;
 * the length is Telegram's declared duration, reserved as declared (300
 * seconds when none). `overCap` means the request slot was refused: the turn
 * goes on to its answer, which sends the cap line (or nothing) without a
 * model call.
 */
export async function hearVoice(candidate: VoiceCandidate, who: VoiceAsker, deps: VoiceDeps): Promise<Heard> {
  const { logger } = deps;
  const refused = (refusal: VoiceRefusal): Heard => ({ line: refusalLine(refusal, candidate.kind, who.pool, deps.pick) });
  const seconds = voiceReservationSeconds(candidate.duration);
  const limit = candidate.maxBytes;
  const early = await precheckVoice({ bytes: candidate.size, maxBytes: limit, seconds }, who.gate, deps);
  if (early !== null) return refused(early);
  if ((await claimVoiceSlot(who.gate, logger)) !== 'counted') return { overCap: true };

  let bytes: Uint8Array;
  try {
    const info = await deps.api.getFile(candidate.fileId);
    if (info.file_size !== undefined && info.file_size > limit) return refused(refuse(logger, 'size', { bytes: info.file_size }));
    if (info.file_path === undefined) throw new Error('getFile returned no path');
    bytes = await deps.fetchFile(info.file_path, limit);
  } catch (error) {
    if (error instanceof DownloadTooLarge) return refused(refuse(logger, 'size', { bytes: limit + 1 }));
    logError(logger, error, 'voice_download_failed');
    return refused('failed');
  }
  if (bytes.byteLength > limit) return refused(refuse(logger, 'size', { bytes: bytes.byteLength }));
  if (bytes.byteLength === 0) return refused('failed');

  const heard = await hearAudio({ bytes, filename: candidate.filename, mimeType: candidate.mimeType }, seconds, who, deps);
  return 'refused' in heard ? refused(heard.refused) : heard;
}

/** A store failure says no, and the counted take decides. */
async function peekCapped(gate: VoiceGate, logger: Logger): Promise<boolean> {
  try {
    return await gate.capped();
  } catch (error) {
    logError(logger, error, 'voice_cap_peek_failed');
    return false;
  }
}
