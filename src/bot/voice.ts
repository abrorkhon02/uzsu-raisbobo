import type { Api } from 'grammy';
import type { Message } from 'grammy/types';
import { line } from '../copy';
import { MAX_MESSAGE_CHARS } from '../assistant';
import { logError, type Logger } from '../logger';
import { MAX_VIDEO_BYTES, MAX_VOICE_BYTES, MAX_VOICE_SECONDS, STT_MODEL, SttIndeterminate, sttCostMicroUsd, voiceReservationSeconds, type Transcriber } from '../model/transcribe';
import type { SpendLedger } from '../model/spend';
import type { MemberRequestOutcome, SpendPool } from '../store/types';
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
  /** Largest file accepted, in bytes: 5 MB for voice, audio and round video notes, 20 MB for videos. */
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

export interface VoiceDeps {
  api: Pick<Api, 'getFile'>;
  fetchFile: FileFetcher;
  /** Absent without an ElevenLabs key. */
  transcribe: Transcriber | undefined;
  spend: SpendLedger;
  logger: Logger;
  pick: PickLine;
}

/** The transcript of a recording, or the fixed line to send instead; no model call follows a line. */
export type Heard = { transcript: string } | { line: string } | { overCap: true };

/**
 * Checks the limits, claims the member's request slot, downloads the
 * recording, has it transcribed and records the cost. Everything that can be
 * refused is refused before the download. The size cap is hard; the length is
 * Telegram's declared duration, reserved as declared (300 seconds when none). `overCap` means the
 * request slot was refused: the turn goes on to its answer, which sends the
 * cap line (or nothing) without a model call. Logs carry the event, seconds
 * and bytes only, never audio or text.
 */
export async function hearVoice(
  candidate: VoiceCandidate,
  who: { pool: SpendPool; userId: number; gate?: VoiceGate },
  deps: VoiceDeps,
): Promise<Heard> {
  const { logger, pick, transcribe, spend } = deps;
  if (transcribe === undefined) return { line: line('voiceOff', pick) };
  const refused = (reason: 'duration' | 'size' | 'cap', extra: Record<string, number>): Heard => {
    logger.info({ event: 'voice_refused', reason, ...extra }, 'voice refused');
    return { line: line(reason === 'cap' ? 'voiceCapped' : candidate.kind === 'video' ? (reason === 'duration' ? 'videoTooLong' : 'videoTooBig') : reason === 'duration' ? 'voiceTooLong' : 'voiceTooBig', pick) };
  };
  const seconds = voiceReservationSeconds(candidate.duration);
  const limit = candidate.maxBytes;
  if (candidate.size !== undefined && candidate.size > limit) return refused('size', { bytes: candidate.size });
  if (seconds > MAX_VOICE_SECONDS) return refused('duration', { seconds });
  if (who.gate !== undefined && (await peekCapped(who.gate, logger))) return refused('cap', { seconds });

  if (who.gate !== undefined) {
    let claimed: MemberRequestOutcome | 'failed';
    try {
      claimed = await who.gate.claimRequest();
    } catch (error) {
      logError(logger, error, 'member_cap_failed');
      claimed = 'failed';
    }
    if (claimed !== 'counted') return { overCap: true };
  }

  let bytes: Uint8Array;
  try {
    const info = await deps.api.getFile(candidate.fileId);
    if (info.file_size !== undefined && info.file_size > limit) return refused('size', { bytes: info.file_size });
    if (info.file_path === undefined) throw new Error('getFile returned no path');
    bytes = await deps.fetchFile(info.file_path, limit);
  } catch (error) {
    if (error instanceof DownloadTooLarge) return refused('size', { bytes: limit + 1 });
    logError(logger, error, 'voice_download_failed');
    return { line: line('voiceFailed', pick) };
  }
  if (bytes.byteLength > limit) return refused('size', { bytes: bytes.byteLength });
  if (bytes.byteLength === 0) return { line: line('voiceFailed', pick) };

  if (who.gate !== undefined) {
    let taken: boolean;
    try {
      taken = await who.gate.take();
    } catch (error) {
      logError(logger, error, 'voice_cap_failed');
      return { line: line('voiceFailed', pick) };
    }
    if (!taken) return refused('cap', { seconds });
  }

  const withKeyterms = (transcribe.keytermCount ?? 0) > 0;
  const maxCost = sttCostMicroUsd(seconds, withKeyterms);
  if (!(await spend.flush(who.pool))) return { line: line('voiceFailed', pick) };
  const reservation = await spend.reserve(who.pool, maxCost);
  if (reservation === 'held') return { line: line('budgetHeld', pick) };
  if (reservation === 'spent') return { line: line(who.pool === 'member' ? 'memberBudgetReached' : 'budgetReached', pick) };
  const book = (costMicroUsd: number): Promise<boolean> =>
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
    });
  let heard: { text: string; seconds?: number };
  try {
    heard = await transcribe({ bytes, filename: candidate.filename, mimeType: candidate.mimeType });
  } catch (error) {
    // The call may have been billed without an answer: book the whole reservation rather than nothing.
    if (error instanceof SttIndeterminate) await book(sttCostMicroUsd(seconds, (transcribe.keytermCount ?? 0) > 0));
    reservation.release();
    logError(logger, error, 'voice_transcribe_failed');
    return { line: line('voiceFailed', pick) };
  }
  // The audio is billed once it was read, whatever the text turned out to be: by the length the API reports, else by the bound.
  // Keyterms may have been dropped during the call (the API rejected them): the price is the one of the request that was read.
  await book(sttCostMicroUsd(heard.seconds ?? seconds, (transcribe.keytermCount ?? 0) > 0));
  reservation.release();
  logger.info({ event: 'voice_read', seconds: heard.seconds ?? seconds, bytes: bytes.byteLength, keyterms: transcribe.keytermCount ?? 0 }, 'voice read');
  const transcript = heard.text.trim();
  if (transcript === '') return { line: line('voiceEmpty', pick) };
  return { transcript: truncate(transcript, MAX_MESSAGE_CHARS) };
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
