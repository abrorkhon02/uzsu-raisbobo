import path from 'node:path';
import { buildHomePage } from '../../src/web/siteBuild';

/** The home page built from the real design source and the real patch notes, once per test file. */
export const SITE_SOURCE_DIR = path.resolve(__dirname, '../../site');
export const HOME_PAGE = buildHomePage(SITE_SOURCE_DIR);
