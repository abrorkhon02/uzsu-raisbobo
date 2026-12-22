import { zip, type ZipPart } from './zip';

// Office packages with the parts Excel, Word, PowerPoint and LibreOffice write, reduced to what the tests need.

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const RELATIONSHIPS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const APPLICATION = 'application/vnd.openxmlformats-officedocument.';

export interface Relation {
  id: string;
  /** Last word of the relationship type. */
  type: string;
  target: string;
  external?: boolean;
}

export function relations(list: readonly Relation[]): string {
  const items = list.map(
    ({ id, type, target, external }) =>
      `<Relationship Id="${id}" Type="${OFFICE}/${type}" Target="${target}"${external === true ? ' TargetMode="External"' : ''}/>`,
  );
  return `${HEAD}<Relationships xmlns="${RELATIONSHIPS}">${items.join('')}</Relationships>`;
}

function officeParts(mainType: string, main: string, defaults = ''): ZipPart[] {
  return [
    {
      name: '[Content_Types].xml',
      data: `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/>${defaults}<Override PartName="/${main}" ContentType="${mainType}"/></Types>`,
    },
    { name: '_rels/.rels', data: relations([{ id: 'rId1', type: 'officeDocument', target: main }]) },
  ];
}

export const XLSX_TYPE = `${APPLICATION}spreadsheetml.sheet.main+xml`;
const MAIN_NAMESPACE = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';

export interface SheetSpec {
  name: string;
  /** The `<row>` elements. */
  rows: string;
  state?: 'hidden' | 'veryHidden';
}

export interface WorkbookSpec {
  sheets: readonly SheetSpec[];
  /** The `<si>` elements. */
  strings?: string;
  /** Content of the style sheet. */
  styles?: string;
  date1904?: boolean;
  mainType?: string;
  /** More `<Default>` elements of the content types. */
  defaults?: string;
  extra?: readonly ZipPart[];
}

export function xlsx({ sheets, strings, styles, date1904 = false, mainType = XLSX_TYPE, defaults, extra = [] }: WorkbookSpec): Buffer {
  const list = sheets.map(
    ({ name, state }, i) => `<sheet name="${name}" sheetId="${i + 1}"${state === undefined ? '' : ` state="${state}"`} r:id="rId${i + 1}"/>`,
  );
  const links: Relation[] = sheets.map((_, i) => ({ id: `rId${i + 1}`, type: 'worksheet', target: `worksheets/sheet${i + 1}.xml` }));
  const parts: ZipPart[] = [
    ...officeParts(mainType, 'xl/workbook.xml', defaults),
    {
      name: 'xl/workbook.xml',
      data: `${HEAD}<workbook ${MAIN_NAMESPACE} xmlns:r="${OFFICE}"><workbookPr${date1904 ? ' date1904="1"' : ''}/><sheets>${list.join('')}</sheets></workbook>`,
    },
    ...sheets.map(({ rows }, i) => ({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: `${HEAD}<worksheet ${MAIN_NAMESPACE}><sheetData>${rows}</sheetData></worksheet>`,
    })),
  ];
  if (strings !== undefined) {
    links.push({ id: 'strings', type: 'sharedStrings', target: 'sharedStrings.xml' });
    parts.push({ name: 'xl/sharedStrings.xml', data: `${HEAD}<sst ${MAIN_NAMESPACE}>${strings}</sst>` });
  }
  if (styles !== undefined) {
    links.push({ id: 'styles', type: 'styles', target: 'styles.xml' });
    parts.push({ name: 'xl/styles.xml', data: `${HEAD}<styleSheet ${MAIN_NAMESPACE}>${styles}</styleSheet>` });
  }
  parts.push({ name: 'xl/_rels/workbook.xml.rels', data: relations(links) }, ...extra);
  return zip(parts);
}

const WORD = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

export interface DocumentSpec {
  body: string;
  /** Other parts of the document by relationship type, such as `styles`, with their content. */
  parts?: Readonly<Record<string, string>>;
  links?: readonly Relation[];
  extra?: readonly ZipPart[];
  /** Written before the root element. */
  prolog?: string;
}

export function docxParts({ body, parts = {}, links = [], extra = [], prolog = '' }: DocumentSpec): ZipPart[] {
  const own = Object.keys(parts).map((type): Relation => ({ id: type, type, target: `${type}.xml` }));
  return [
    ...officeParts(`${APPLICATION}wordprocessingml.document.main+xml`, 'word/document.xml'),
    { name: 'word/document.xml', data: `${HEAD}${prolog}<w:document ${WORD}><w:body>${body}</w:body></w:document>` },
    { name: 'word/_rels/document.xml.rels', data: relations([...own, ...links]) },
    ...Object.entries(parts).map(([type, content]) => ({ name: `word/${type}.xml`, data: `${HEAD}<w:${type} ${WORD}>${content}</w:${type}>` })),
    ...extra,
  ];
}

export function docx(spec: DocumentSpec): Buffer {
  return zip(docxParts(spec));
}

/** A Word paragraph with plain text. */
export function paragraph(text: string, format = ''): string {
  return `<w:p>${format === '' ? '' : `<w:pPr>${format}</w:pPr>`}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
}

const DRAWING =
  `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="${OFFICE}"`;

export interface SlideSpec {
  /** The shapes on the slide. */
  shapes: string;
  /** The shapes on its notes page. */
  notes?: string;
  hidden?: boolean;
}

/** `order` lists the slides, by position in `slides`, in the order of the show. */
export function pptx(slides: readonly SlideSpec[], order: readonly number[], mainType = `${APPLICATION}presentationml.presentation.main+xml`): Buffer {
  const parts = officeParts(mainType, 'ppt/presentation.xml');
  const ids = order.map((slide, i) => `<p:sldId id="${256 + i}" r:id="slide${slide}"/>`).join('');
  parts.push(
    { name: 'ppt/presentation.xml', data: `${HEAD}<p:presentation ${DRAWING}><p:sldIdLst>${ids}</p:sldIdLst></p:presentation>` },
    {
      name: 'ppt/_rels/presentation.xml.rels',
      data: relations(slides.map((_, i) => ({ id: `slide${i}`, type: 'slide', target: `slides/slide${i}.xml` }))),
    },
  );
  slides.forEach(({ shapes, notes, hidden }, i) => {
    const tree = (root: string, content: string, more = ''): string =>
      `${HEAD}<p:${root} ${DRAWING}${more}><p:cSld><p:spTree>${content}</p:spTree></p:cSld></p:${root}>`;
    parts.push({ name: `ppt/slides/slide${i}.xml`, data: tree('sld', shapes, hidden === true ? ' show="0"' : '') });
    if (notes === undefined) return;
    parts.push(
      { name: `ppt/slides/_rels/slide${i}.xml.rels`, data: relations([{ id: 'n', type: 'notesSlide', target: `../notesSlides/notes${i}.xml` }]) },
      { name: `ppt/notesSlides/notes${i}.xml`, data: tree('notes', notes) },
    );
  });
  return zip(parts);
}

/** A shape with one paragraph per text; `placeholder` is its kind on the slide layout. */
export function shape(texts: readonly string[], placeholder?: string): string {
  const kind = placeholder === undefined ? '' : `<p:ph type="${placeholder}"/>`;
  const paragraphs = texts.map((text) => `<a:p><a:r><a:t>${text}</a:t></a:r></a:p>`).join('');
  return `<p:sp><p:nvSpPr><p:nvPr>${kind}</p:nvPr></p:nvSpPr><p:txBody>${paragraphs}</p:txBody></p:sp>`;
}

const OPEN_NAMESPACES = ['office', 'style', 'text', 'table', 'draw', 'presentation', 'svg']
  .map((name) => `xmlns:${name}="urn:oasis:names:tc:opendocument:xmlns:${name}:1.0"`)
  .join(' ');

/** An OpenDocument file: `styles` are the automatic styles, `body` the content of its body. */
export function openDocument(
  kind: 'spreadsheet' | 'text' | 'presentation',
  body: string,
  { styles = '', extra = [] }: { styles?: string; extra?: readonly ZipPart[] } = {},
): Buffer {
  return zip([
    { name: 'mimetype', data: `application/vnd.oasis.opendocument.${kind}` },
    {
      name: 'content.xml',
      data: `${HEAD}<office:document-content ${OPEN_NAMESPACES}><office:automatic-styles>${styles}</office:automatic-styles><office:body><office:${kind}>${body}</office:${kind}></office:body></office:document-content>`,
    },
    ...extra,
  ]);
}
