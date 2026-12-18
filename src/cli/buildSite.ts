import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { BUILT_SITE_DIR, HASHES_FILE, HTML_FILE } from '../web/home';
import { buildHomePage } from '../web/siteBuild';

// Builds the home page of rais.studentsunion.uz as part of `npm run build`:
// site/index.src.html, the fonts in site/fonts and the patch notes of src/patchNotes.ts
// become dist/site/index.html, with the hashes of its inline scripts beside it.

const SOURCE_DIR = path.resolve(__dirname, '../../site');

const page = buildHomePage(SOURCE_DIR);
mkdirSync(BUILT_SITE_DIR, { recursive: true });
writeFileSync(path.join(BUILT_SITE_DIR, HTML_FILE), page.html);
writeFileSync(path.join(BUILT_SITE_DIR, HASHES_FILE), `${JSON.stringify(page.scriptHashes)}\n`);
process.stdout.write(`site built: ${page.html.length} bytes, ${page.scriptHashes.length} inline scripts hashed\n`);
