// The daily brief as a drawn answer: the date, then a row per meeting, task and review.
import { el, icon } from './common.js?v=98a0073fd3a5';
import { readBlocks } from './markdown.js?v=20ceb2654155';

/** What stands left of a row that has no time, by its section. */
const LEADS = {
  'Due today': () => icon('tick', 18),
  Late: () => icon('warn', 18),
  Stuck: () => icon('warn', 18),
  'To review': () => icon('pr', 18),
};
const LEAD = (day) => (day.startsWith('Next ') ? icon('clock', 18) : '');
const MORE = /^\d+ more$/;

/** A row of the brief: the time or the icon, the title, and the detail under it. */
function briefRow(item, section) {
  const parts = item.children.filter((part) => typeof part !== 'string' || part.trim() !== '');
  const time = ['b', 'strong'].includes(parts[0]?.tag) ? parts.shift() : null;
  const detail = parts.length > 1 && parts.at(-1).tag === 'em' ? parts.pop() : null;
  const more = parts.length === 1 && MORE.test(parts[0]);
  const lead = time !== null ? time.children : more ? [] : [(LEADS[section] ?? (() => LEAD(section)))()];
  return el(
    'li',
    null,
    el('span', { class: section === 'Late' && !more ? 'bl late' : 'bl' }, ...lead),
    el('span', { class: more ? 'bt more' : 'bt' }, ...parts.map((part) => (typeof part === 'string' ? part.trim() : part))),
    ...(detail === null ? [] : [el('span', { class: 'bm' }, ...detail.children)]),
  );
}

/** Whether this answer is the brief: its question ran the built-in skill, and the text begins with the date. */
export const isBrief = (question, row) => question?.skill?.id === 'brief' && row.markdown.startsWith('### ');

export function briefBlocks(markdown) {
  let section = null;
  return readBlocks(markdown).map(({ node, opener }) => {
    if (node === undefined) return el('p', null, opener);
    if (node.tag === 'ul') {
      const timed = node.children.some((item) => ['b', 'strong'].includes(item.children[0]?.tag));
      return { ...node, attrs: { ...node.attrs, ...(timed ? { class: 'timed' } : {}) }, children: node.children.map((item) => briefRow(item, section ?? '')) };
    }
    if (node.tag !== 'h3') return node;
    if (section === null) {
      section = '';
      return node;
    }
    section = node.children.join('');
    return { ...node, attrs: { class: 'bs' } };
  });
}
