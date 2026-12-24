import type { FakeElement } from './fakeDom';

// Reads the question the Mini App puts before a link to an unknown site, as a person sees it.

/** The question that stands in the page, null while there is none; one on its way out no longer counts. */
export const question = (root: FakeElement): FakeElement | null => root.querySelectorAll('.lq').find((node) => !node.classList.contains('lq-leaving')) ?? null;

/** What it says, part by part: the site, the site in its own letters, the tag, the address and the notice. */
export const lines = (asked: FakeElement | null): string[] | null =>
  asked === null ? null : ['.lq-site', '.lq-also', '.lq-tag', '.lq-addr', '.lq-note'].flatMap((part) => asked.querySelector(part)?.textContent ?? []);

export function answerButton(root: FakeElement, words: 'Open' | 'Copy link' | 'Cancel'): FakeElement {
  const button = question(root)?.querySelectorAll('button').find((node) => node.textContent === words);
  if (button === undefined) throw new Error(`no ${words} in a question`);
  return button;
}
