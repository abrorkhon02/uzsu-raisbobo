import { randomUUID } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import type { QuestionFile } from '../../src/questions/types';
import type { Store } from '../../src/store/types';
import type { LabTelegram } from '../telegram';
import { ago } from './dates';
import { lab } from './people';

/** One part of a PNG: its length, name, bytes and checksum. */
function chunk(name: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(name, 'latin1'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/** A drawing of a hall with its stage, as a PNG made here, so the lab holds no picture of anything real. */
function stagePicture(): Buffer {
  const [width, height] = [640, 420];
  const rows = Buffer.alloc(height * (width * 3 + 1));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const stage = y > 230 && y < 290 && x > 110 && x < 530;
      const curtain = y > 60 && y <= 230 && x > 150 && x < 490;
      const colour = stage ? [139, 101, 74] : curtain ? (x % 44 < 6 ? [88, 44, 50] : [112, 58, 62]) : y >= 290 ? [184, 150, 118] : [214, 208, 198];
      rows.set(colour, y * (width * 3 + 1) + 1 + x * 3);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

/** A one page PDF with one line of text. */
function onePage(line: string): Buffer {
  const content = `BT /F1 24 Tf 60 760 Td (${line}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, at) => {
    const offset = pdf.length;
    pdf += `${at + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const table = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
  return Buffer.from(`${pdf}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`, 'latin1');
}

interface LabAnswer {
  text: string;
  files?: QuestionFile[];
}

interface LabQuestion {
  asker: string;
  words: string;
  files?: QuestionFile[];
  daysAgo: number;
  /** By person: an answer, nothing yet, or never reached. */
  people: Record<string, LabAnswer | 'waits' | 'missed'>;
  closed?: true;
}

/** Questions in every state the app shows: waiting, answered, not reached, closed, with files and with long words. */
export async function seedQuestions({ store, telegram, now }: { store: Store; telegram: LabTelegram; now: Date }): Promise<void> {
  const file = (name: string, kind: QuestionFile['kind'], bytes: Buffer): QuestionFile => {
    const fileId = `lab-question-${randomUUID()}`;
    telegram.keep(fileId, bytes);
    return { fileId, name, kind, size: bytes.byteLength };
  };
  const plan = file('Hall plan.pdf', 'pdf', onePage('Hall 2, seats for 350'));
  const questions: LabQuestion[] = [
    {
      asker: 'jahon',
      words: 'Does this hall plan work for the Spring Festival?',
      files: [plan],
      daysAgo: 3,
      people: { malika: { text: 'Move the stage left.', files: [file('Stage.png', 'image', stagePicture()), file('Sizes.pdf', 'pdf', onePage('Stage 8 by 4 metres'))] }, bahrom: { text: 'Works for me' }, sardor: 'waits' },
    },
    { asker: 'anora', words: 'Which day suits you for the interview?', daysAgo: 2, people: { jahon: 'waits', malika: { text: 'Thursday, after 4' } } },
    { asker: 'jahon', words: 'Can the UK send two people for the opening?', daysAgo: 1, people: { gulnora: 'missed', kamola: 'waits' } },
    { asker: 'jahon', words: 'Is the courtyard free on Saturday?', daysAgo: 6, people: { kamola: { text: 'Yes, from noon.' } }, closed: true },
    { asker: 'anora', words: 'Who writes the welcome note for the new members of the next term?', daysAgo: 4, people: { jahon: { text: 'The IT team drafts it, and the operations team checks the dates before it goes out.' } } },
    {
      asker: 'anora',
      words:
        'Could you check the whole seating, catering and volunteer plan for the Spring Festival once more, especially the corner for the children, the second sponsor, the permit for the courtyard and whether the sound and light offer still holds, and say what is missing before Friday?',
      files: [file('Spring Festival seating, catering and volunteer plan, third version with comments.pdf', 'pdf', onePage('Plan, third version'))],
      daysAgo: 0,
      people: { malika: 'waits' },
    },
  ];

  for (const [at, one] of questions.entries()) {
    const id = randomUUID();
    const createdAt = ago(now, one.daysAgo, at);
    const askerId = lab(one.asker).id;
    await store.questions.create(
      { id, askerId, text: one.words, files: one.files ?? [], createdAt },
      Object.keys(one.people).map((key) => lab(key).id),
      { since: new Date(now.getTime() + 1), limit: 10 },
    );
    for (const [key, what] of Object.entries(one.people)) {
      const userId = lab(key).id;
      await store.questions.claimSend(id, userId);
      if (what === 'missed') await store.questions.markNotReached(id, userId);
      else {
        await store.questions.markSent(id, userId, 900 + at);
        if (what !== 'waits') await store.questions.saveAnswer(id, userId, { text: what.text, files: what.files ?? [] }, createdAt);
      }
    }
    if (one.closed === true) {
      await store.questions.close(id, { why: 'answered' }, createdAt);
      await store.questions.claimEnd(id, createdAt);
      await store.questions.markEndSent(id, createdAt);
    }
  }
}
