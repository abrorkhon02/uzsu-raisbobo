import type { FileRefusal } from './types';

// What the name of a file alone already decides. The one list of the endings that are read and of those that never are.

/** Kinds of plain text by ending. Content alone cannot tell them apart. */
export const TEXT_FORMATS: ReadonlyMap<string, string> = new Map(Object.entries({
  txt: 'TXT', md: 'MD', csv: 'CSV', tsv: 'TSV', log: 'LOG', json: 'JSON', xml: 'XML', yaml: 'YAML', yml: 'YAML',
  ics: 'ICS', vcf: 'VCF', html: 'HTML', htm: 'HTML', rtf: 'RTF', eml: 'EML',
}));
/** Packages by ending, templates and slide shows included. What is inside decides; the ending only says what was meant. */
export const PACKAGE_FORMATS: ReadonlyMap<string, string> = new Map(Object.entries({
  xlsx: 'XLSX', xltx: 'XLSX', docx: 'DOCX', dotx: 'DOCX', pptx: 'PPTX', potx: 'PPTX', ppsx: 'PPTX', ods: 'ODS', odt: 'ODT', odp: 'ODP',
}));

/** Photos of an iPhone, turned into JPEG. */
export const HEIC_ENDINGS: ReadonlySet<string> = new Set(['heic', 'heif']);

/** Pages, Numbers and Keynote. */
export const APPLE_ENDINGS: ReadonlySet<string> = new Set(['pages', 'numbers', 'key']);
/** Keynote and key files share an ending: by name alone `.key` is a key file. */
const SECRET_ENDINGS = ['env', 'pem', 'key', 'ppk', 'p12', 'pfx', 'jks', 'keystore'];
const OLD_OFFICE_ENDINGS = ['doc', 'dot', 'xls', 'xlt', 'ppt', 'pot', 'pps'];
const MACRO_ENDINGS = ['xlsm', 'xlsb', 'xltm', 'xlam', 'docm', 'dotm', 'pptm', 'potm', 'ppsm', 'ppam'];
/** Archives and programs. */
const OTHER_ENDINGS = [
  'zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst', 'iso', 'dmg',
  'exe', 'msi', 'dll', 'bat', 'cmd', 'ps1', 'vbs', 'scr', 'sh', 'pkg', 'deb', 'rpm', 'apk', 'ipa', 'jar',
];

export const REFUSED_ENDINGS: ReadonlyMap<string, FileRefusal> = new Map([
  ...OTHER_ENDINGS.map((ending) => [ending, 'type'] as const),
  ...OLD_OFFICE_ENDINGS.map((ending) => [ending, 'old_office'] as const),
  ...MACRO_ENDINGS.map((ending) => [ending, 'macros'] as const),
  ...[...APPLE_ENDINGS].map((ending) => [ending, 'apple'] as const),
  ...SECRET_ENDINGS.map((ending) => [ending, 'secret'] as const),
]);

/** The ending of a file name in lower case, '' without one. */
export function endingOf(name: string): string {
  return /\.([^.\s]{1,20})\s*$/.exec(name.slice(-40))?.[1]?.toLowerCase() ?? '';
}

/** What a file of this name is read into text as; null when its ending is none the reader knows. */
export function readFormatOf(name: string): string | null {
  const ending = endingOf(name);
  return TEXT_FORMATS.get(ending) ?? PACKAGE_FORMATS.get(ending) ?? null;
}

/** Why a file of this name is never read, whatever is in it; null when only its content can tell. */
export function refusedByName(name: string): FileRefusal | null {
  const file = name.trim().split(/[\\/]/).at(-1)!.toLowerCase();
  if (/^\.env(?:$|\.)/.test(file) || /^id_(?:rsa|dsa|ecdsa|ed25519)(?:$|\.)/.test(file)) return 'secret';
  return REFUSED_ENDINGS.get(endingOf(file)) ?? null;
}
