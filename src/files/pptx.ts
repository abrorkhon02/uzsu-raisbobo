import { isSuperseded, relationshipId, relationships } from './ooxml';
import { Flow, slideHeading, type TextOutput } from './output';
import { Refusal } from './types';
import { attribute, readXml, type XmlTag } from './xml';
import type { Package } from './zip';

// PowerPoint presentations: the text of every slide in the order of the show, with its speaker notes.

interface ShapeReader {
  /** Called once, before any text. */
  onRoot?(root: XmlTag): void;
  /** Whether the text of a shape is read, by the kind of placeholder it is; null for a shape that is none. */
  wanted(placeholder: string | null): boolean;
}

async function readShapes(pack: Package, part: string, flow: Flow, reader: ShapeReader): Promise<void> {
  let ignored = false;
  await readXml(pack, part, {
    skip: isSuperseded,
    open(tag, parent) {
      if (parent === '') reader.onRoot?.(tag);
      // The placeholder of a shape is always declared before its text.
      else if (tag.name === 'sp') ignored = !reader.wanted(null);
      else if (tag.name === 'ph') ignored = !reader.wanted(attribute(tag, 'type') ?? 'obj');
      else if (tag.name === 'p') flow.openParagraph();
      else if (tag.name === 'br') flow.add('\n');
      else if (tag.name === 'tr') flow.openRow();
      else if (tag.name === 'tc') flow.openBox();
    },
    text(value, element) {
      if (element === 't' && !ignored) flow.add(value);
    },
    close(name) {
      if (name === 'sp') ignored = false;
      else if (name === 'p') flow.closeParagraph();
      else if (name === 'tc') flow.closeCell();
      else if (name === 'tr') flow.closeRow();
    },
  });
}

/** Writes every slide. Returns whether any held text. */
export async function readPptx(pack: Package, main: string, out: TextOutput): Promise<boolean> {
  const slides: (string | undefined)[] = [];
  await readXml(pack, main, {
    open(tag, parent) {
      if (tag.name === 'sldId' && parent === 'sldIdLst') slides.push(relationshipId(tag));
    },
  });
  const parts = await relationships(pack, main);
  const flow = new Flow(out);
  for (const [index, id] of slides.entries()) {
    if (out.truncated) break;
    const slide = parts.find((part) => part.id === id);
    if (slide === undefined) throw new Refusal('broken');
    await readShapes(pack, slide.target, flow, {
      onRoot: (root) => out.add(slideHeading(index + 1, ['0', 'false'].includes(attribute(root, 'show') ?? ''))),
      wanted: (placeholder) => placeholder !== 'sldNum',
    });
    const notes = (await relationships(pack, slide.target)).find((part) => part.type === 'notesSlide');
    if (notes === undefined) continue;
    flow.openBox();
    await readShapes(pack, notes.target, flow, { wanted: (placeholder) => placeholder === 'body' });
    flow.speakerNotes(flow.closeBox());
  }
  return flow.hasText;
}
