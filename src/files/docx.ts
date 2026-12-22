import { isSuperseded, relationships } from './ooxml';
import { Flow, type TextOutput } from './output';
import { attribute, count, readXml, type XmlHandler, type XmlTag } from './xml';
import type { Package } from './zip';

// Word documents: paragraphs, headings, lists, tables and notes in document order.

/** Levels of a list and of headings. */
const LEVELS = 9;

interface ParagraphFormat {
  style?: string;
  /** Heading level from 1, 0 for plain text. */
  heading?: number;
  list?: string;
  level?: number;
}

/** Collects the formatting of a paragraph or of a paragraph style, which use the same elements. */
function readFormat(format: ParagraphFormat, tag: XmlTag, parent: string): void {
  if (parent === 'pPr' && tag.name === 'pStyle') format.style = attribute(tag, 'val');
  if (parent === 'pPr' && tag.name === 'outlineLvl') {
    const level = count(tag, 'val', LEVELS, LEVELS);
    format.heading = level < LEVELS ? level + 1 : 0;
  }
  if (parent === 'numPr' && tag.name === 'numId') format.list = attribute(tag, 'val');
  if (parent === 'numPr' && tag.name === 'ilvl') format.level = count(tag, 'val', 0, LEVELS - 1);
}

type Styles = ReadonlyMap<string, ParagraphFormat>;

async function readStyles(pack: Package, part: string): Promise<Styles> {
  const styles = new Map<string, ParagraphFormat>();
  let current: ParagraphFormat = {};
  await readXml(pack, part, {
    skip: isSuperseded,
    open(tag, parent) {
      if (tag.name === 'style') {
        current = {};
        styles.set(attribute(tag, 'styleId') ?? '', current);
      } else if (parent === 'style' && tag.name === 'basedOn') current.style = attribute(tag, 'val');
      else if (parent === 'style' && tag.name === 'name') {
        // The built-in names are English in every language of Word.
        const heading = /^heading ([1-9])$/i.exec(attribute(tag, 'val') ?? '')?.[1];
        if (heading !== undefined) current.heading = Number(heading);
      } else readFormat(current, tag, parent);
    },
  });
  return styles;
}

/** A paragraph's format with everything its style and the styles below that add. */
function resolveFormat(own: ParagraphFormat, styles: Styles): ParagraphFormat {
  const resolved: ParagraphFormat = { ...own };
  const seen = new Set<string>();
  let name = own.style;
  while (name !== undefined && !seen.has(name)) {
    seen.add(name);
    const style = styles.get(name);
    resolved.heading ??= style?.heading;
    resolved.list ??= style?.list;
    resolved.level ??= style?.level;
    name = style?.style;
  }
  return resolved;
}

interface ListLevel {
  format: string;
  /** Label such as "%1.%2." with the numbers of the levels in it. */
  label: string;
  start: number;
}

function roman(value: number): string {
  if (value > 3999) return String(value);
  const steps: readonly (readonly [number, string])[] = [
    [1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i'],
  ];
  let rest = value;
  let text = '';
  for (const [step, letters] of steps) {
    while (rest >= step) {
      text += letters;
      rest -= step;
    }
  }
  return text;
}

function numeral(value: number, format: string): string {
  if (format === 'lowerRoman') return roman(value);
  if (format === 'upperRoman') return roman(value).toUpperCase();
  if ((format === 'lowerLetter' || format === 'upperLetter') && value >= 1) {
    // Word goes on after z with aa, bb, cc.
    const letter = String.fromCharCode(((value - 1) % 26) + (format === 'lowerLetter' ? 97 : 65));
    return letter.repeat(Math.min(Math.ceil(value / 26), 5));
  }
  return String(value);
}

/** The lists of a document and how far each has counted. */
class Lists {
  private readonly definitions = new Map<string, ListLevel[]>();
  private readonly lists = new Map<string, { definition: string; restarts: Map<number, number> }>();
  /** Current numbers by definition: lists that share one go on counting. */
  private readonly counters = new Map<string, (number | undefined)[]>();
  private readonly started = new Set<string>();

  static async read(pack: Package, part: string): Promise<Lists> {
    const lists = new Lists();
    let levels: ListLevel[] = [];
    let level: ListLevel | undefined;
    let list = { definition: '', restarts: new Map<number, number>() };
    let override = 0;
    await readXml(pack, part, {
      open(tag, parent) {
        const value = attribute(tag, 'val') ?? '';
        if (tag.name === 'abstractNum') {
          levels = [];
          lists.definitions.set(attribute(tag, 'abstractNumId') ?? '', levels);
        } else if (tag.name === 'num') {
          list = { definition: '', restarts: new Map() };
          lists.lists.set(attribute(tag, 'numId') ?? '', list);
        } else if (tag.name === 'abstractNumId' && parent === 'num') list.definition = value;
        else if (tag.name === 'lvlOverride') override = count(tag, 'ilvl', 0, LEVELS - 1);
        else if (tag.name === 'startOverride') list.restarts.set(override, count(tag, 'val', 1, Number.MAX_SAFE_INTEGER));
        else if (tag.name === 'lvl') {
          level = { format: 'decimal', label: '', start: 1 };
          if (parent === 'abstractNum') levels[count(tag, 'ilvl', 0, LEVELS - 1)] = level;
        } else if (parent === 'lvl' && level !== undefined) {
          if (tag.name === 'start') level.start = count(tag, 'val', 1, Number.MAX_SAFE_INTEGER);
          if (tag.name === 'numFmt') level.format = value;
          if (tag.name === 'lvlText') level.label = value;
        }
      },
    });
    return lists;
  }

  /** Label of the next item of a list, null when the paragraph is in none. */
  next(id: string, level: number): string | null {
    const list = this.lists.get(id);
    const levels = list === undefined ? undefined : this.definitions.get(list.definition);
    const own = levels?.[level];
    if (list === undefined || levels === undefined || own === undefined) return null;
    const counters = this.counters.get(list.definition) ?? [];
    this.counters.set(list.definition, counters);
    if (!this.started.has(id)) {
      this.started.add(id);
      for (const [restarted, start] of list.restarts) counters[restarted] = start - 1;
    }
    counters[level] = (counters[level] ?? own.start - 1) + 1;
    counters.length = level + 1;
    if (own.format === 'bullet') return '-';
    if (own.format === 'none') return null;
    const label = own.label.replace(/%([1-9])/g, (_, digit: string) => {
      const index = Number(digit) - 1;
      return numeral(counters[index] ?? levels[index]?.start ?? 1, levels[index]?.format ?? 'decimal');
    });
    return label.trim() === '' ? null : label;
  }
}

/** Handles the elements of running text, the same in the document and in its notes. */
function textHandler(flow: Flow, prefix: (format: ParagraphFormat) => string, note: (tag: XmlTag) => void): XmlHandler {
  const formats: ParagraphFormat[] = [];
  return {
    skip: isSuperseded,
    open(tag, parent) {
      if (tag.name === 'p') {
        flow.openParagraph();
        formats.push({});
      } else if (tag.name === 'tr') flow.openRow();
      else if (tag.name === 'tc') flow.openBox();
      else if (parent === 'r') {
        if (tag.name === 'tab') flow.add('\t');
        if (tag.name === 'br' || tag.name === 'cr') flow.add('\n');
        if (tag.name === 'noBreakHyphen') flow.add('-');
        if (tag.name === 'footnoteReference' || tag.name === 'endnoteReference') note(tag);
      } else {
        const format = formats.at(-1);
        if (format !== undefined) readFormat(format, tag, parent);
      }
    },
    text(value, element) {
      if (element === 't') flow.add(value);
    },
    close(name) {
      if (name === 'p') flow.closeParagraph(prefix(formats.pop() ?? {}));
      else if (name === 'tc') flow.closeCell();
      else if (name === 'tr') flow.closeRow();
    },
  };
}

/** The texts of footnotes or endnotes by id. */
async function readNotes(pack: Package, part: string, out: TextOutput): Promise<Map<string, string>> {
  const notes = new Map<string, string>();
  const flow = new Flow(out);
  const inner = textHandler(flow, () => '', () => undefined);
  let id = '';
  await readXml(pack, part, {
    ...inner,
    open(tag, parent) {
      if (tag.name === 'footnote' || tag.name === 'endnote') {
        id = attribute(tag, 'id') ?? '';
        flow.openBox();
      } else inner.open?.(tag, parent);
    },
    close(name) {
      if (name === 'footnote' || name === 'endnote') notes.set(id, flow.closeBox());
      else inner.close?.(name);
    },
  });
  return notes;
}

/** Writes the document. Returns whether it held any text. */
export async function readDocx(pack: Package, main: string, out: TextOutput): Promise<boolean> {
  const parts = await relationships(pack, main);
  const part = (type: string): string | undefined => parts.find((candidate) => candidate.type === type)?.target;
  const stylesPart = part('styles');
  const listsPart = part('numbering');
  const footnotesPart = part('footnotes');
  const endnotesPart = part('endnotes');
  const styles = stylesPart === undefined ? new Map<string, ParagraphFormat>() : await readStyles(pack, stylesPart);
  const lists = listsPart === undefined ? new Lists() : await Lists.read(pack, listsPart);
  const footnotes = footnotesPart === undefined ? new Map<string, string>() : await readNotes(pack, footnotesPart, out);
  const endnotes = endnotesPart === undefined ? new Map<string, string>() : await readNotes(pack, endnotesPart, out);

  const flow = new Flow(out);
  const prefix = (own: ParagraphFormat): string => {
    const format = resolveFormat(own, styles);
    const level = format.level ?? 0;
    const label = format.list === undefined ? null : lists.next(format.list, level);
    const heading = format.heading ?? 0;
    if (heading > 0) return `${'#'.repeat(heading)} ${label === null || label === '-' ? '' : `${label} `}`;
    return label === null ? '' : `${'  '.repeat(level)}${label} `;
  };
  await readXml(
    pack,
    main,
    textHandler(flow, prefix, (tag) => {
      const text = (tag.name === 'footnoteReference' ? footnotes : endnotes).get(attribute(tag, 'id') ?? '');
      if (text !== undefined && text !== '') flow.note(text);
    }),
  );
  return flow.hasText;
}
