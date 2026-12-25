import { describe, expect, it } from 'vitest';
import { shapeBlocks, type Resolve } from '../../src/notion/shape';
import type { NotionBlockNode } from '../../src/notion/types';

const OPEN = '00000000-0000-4000-8000-000000000001';
const LIST = '00000000-0000-4000-8000-000000000002';
const CLOSED = '00000000-0000-4000-8000-000000000003';
const ELSEWHERE = '00000000-0000-4000-8000-000000000004';
const bare = (id: string): string => id.replaceAll('-', '');

const resolve: Resolve = (id) => (id === OPEN ? { title: 'Rooms', icon: '🏛', group: false } : id === LIST ? { title: 'Events', icon: null, group: true } : id === CLOSED ? 'closed' : null);
const words = (text: string, more: object = {}): object[] => [{ plain_text: text, ...more }];
const node = (type: string, value: object = {}, children: NotionBlockNode[] = [], id = 'block'): NotionBlockNode => ({ block: { id, type, [type]: value }, children });
const said = (type: string, more: object = {}, children: NotionBlockNode[] = []): NotionBlockNode => node(type, { rich_text: words('Tea'), ...more }, children);
const TEA = [{ t: 'Tea' }];
const signed = 'https://files.example/a/Plan%20B.pdf?X-Amz-Signature=secret';

describe('the blocks of a Notion page in the app', () => {
  it.each<[string, NotionBlockNode, unknown]>([
    ['a heading', said('heading_2'), [{ type: 'heading', level: 2, text: TEA }]],
    ['a heading that folds', said('heading_1', {}, [said('paragraph')]), [{ type: 'heading', level: 1, text: TEA }, { type: 'text', text: TEA }]],
    ['a text', said('paragraph'), [{ type: 'text', text: TEA }]],
    ['an empty text', node('paragraph', { rich_text: [] }), []],
    ['a bullet with one below', said('bulleted_list_item', {}, [said('numbered_list_item')]), [{ type: 'bullet', text: TEA, children: [{ type: 'number', text: TEA }] }]],
    ['a finished to-do', said('to_do', { checked: true }), [{ type: 'todo', done: true, text: TEA }]],
    ['an open to-do', said('to_do', { checked: false }), [{ type: 'todo', done: false, text: TEA }]],
    ['a quote', said('quote'), [{ type: 'quote', text: TEA }]],
    ['a toggle', said('toggle', {}, [said('paragraph')]), [{ type: 'toggle', text: TEA, children: [{ type: 'text', text: TEA }] }]],
    ['a red callout', said('callout', { color: 'red_background', icon: { type: 'emoji', emoji: '⚠️' } }), [{ type: 'callout', icon: '⚠️', tone: 'bad', text: TEA }]],
    ['a green callout with a picture', said('callout', { color: 'green', icon: { type: 'file', file: { url: signed } } }), [{ type: 'callout', icon: null, tone: 'good', text: TEA }]],
    ['a blue callout', said('callout', { color: 'blue_background' }), [{ type: 'callout', icon: null, tone: 'info', text: TEA }]],
    ['a yellow callout', said('callout', { color: 'yellow_background' }), [{ type: 'callout', icon: null, tone: 'warn', text: TEA }]],
    ['a gray callout', said('callout', { color: 'gray_background' }), [{ type: 'callout', icon: null, tone: 'plain', text: TEA }]],
    ['code', said('code', { language: 'bash' }), [{ type: 'code', language: 'bash', text: 'Tea' }]],
    ['a divider', node('divider'), [{ type: 'divider' }]],
    [
      'a table with a head',
      node('table', { has_column_header: true }, [node('table_row', { cells: [words('Task'), words('Team')] }), node('table_row', { cells: [words('Posters'), []] })]),
      [{ type: 'table', head: [[{ t: 'Task' }], [{ t: 'Team' }]], rows: [[[{ t: 'Posters' }], []]] }],
    ],
    ['a table without a head', node('table', { has_column_header: false }, [node('table_row', { cells: [words('Posters')] })]), [{ type: 'table', head: null, rows: [[[{ t: 'Posters' }]]] }]],
    ['a pdf, without its signed address', node('pdf', { type: 'file', file: { url: signed }, caption: [] }), [{ type: 'file', name: 'Plan B.pdf', kind: 'pdf' }]],
    ['a file with a name', node('file', { name: 'List.xlsx', file: { url: signed } }), [{ type: 'file', name: 'List.xlsx', kind: 'file' }]],
    ['a page below', node('child_page', { title: 'Old name' }, [], OPEN), [{ type: 'page', id: OPEN, title: 'Rooms', icon: '🏛' }]],
    ['a database below', node('child_database', { title: 'Events' }, [], LIST), [{ type: 'page', id: LIST, group: true, title: 'Events', icon: null }]],
    ['a page below that is closed to the reader', node('child_page', { title: 'Accounts' }, [], CLOSED), [{ type: 'page', title: 'Accounts', icon: null }]],
    ['a pointer to a closed page', node('link_to_page', { type: 'page_id', page_id: CLOSED }), []],
    ['a pointer to an open page', node('link_to_page', { type: 'page_id', page_id: OPEN }), [{ type: 'page', id: OPEN, title: 'Rooms', icon: '🏛' }]],
    ['a bookmark', node('bookmark', { url: 'https://uni.example/a', caption: words('Uni') }), [{ type: 'link', url: 'https://uni.example/a', title: 'Uni' }]],
    ['an unsafe bookmark', node('bookmark', { url: 'javascript:alert(1)', caption: words('Uni') }), []],
    ['columns, which only hold others', node('column_list', {}, [node('column', {}, [said('paragraph')]), node('column', {}, [said('quote')])]), [{ type: 'text', text: TEA }, { type: 'quote', text: TEA }]],
    ['a type without a drawing', node('breadcrumb'), []],
  ])('draw %s', (_, given, drawn) => {
    expect(shapeBlocks([given], resolve)).toEqual(drawn);
  });

  it.each<[string, string, unknown]>([
    ['an https address', 'https://uni.example/a?b=1', { a: 'https://uni.example/a?b=1' }],
    ['a mail address', 'mailto:info@uni.example', { a: 'mailto:info@uni.example' }],
    ['a script', 'javascript:alert(1)', {}],
    ['a script in capitals behind a space', ' JavaScript:alert(1)', {}],
    ['data', 'data:text/html,<b>x</b>', {}],
    ['a file', 'file:///etc/hosts', {}],
    ['an app', 'tg://resolve?domain=x', {}],
    ['a page of the branch', `https://www.notion.so/Rooms-${bare(OPEN)}?pvs=4`, { a: { page: OPEN } }],
    ['a page of the branch without the host', `/${bare(OPEN)}`, { a: { page: OPEN } }],
    ['a database of the branch', `/${bare(LIST)}`, { a: { page: LIST, group: true } }],
    ['a page closed to the reader', `https://www.notion.so/Accounts-${bare(CLOSED)}`, {}],
    ['a Notion page of somebody else', `https://www.notion.so/${bare(ELSEWHERE)}`, { a: `https://www.notion.so/${bare(ELSEWHERE)}` }],
  ])('lead from a link to %s', (_, href, target) => {
    expect(shapeBlocks([node('paragraph', { rich_text: words('Tea', { href }) })], resolve)).toEqual([{ type: 'text', text: [{ t: 'Tea', ...(target as object) }] }]);
  });

  it('keep how a text is written and nothing else of it', () => {
    const annotations = { bold: true, italic: true, strikethrough: true, code: true, underline: true, color: 'red' };
    expect(shapeBlocks([node('paragraph', { color: 'blue', rich_text: words('Tea', { type: 'text', annotations, text: { content: 'Tea' } }) })], resolve)).toEqual([{ type: 'text', text: [{ t: 'Tea', b: true, i: true, s: true, c: true }] }]);
  });
});
