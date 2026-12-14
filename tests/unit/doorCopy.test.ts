import { describe, expect, it } from 'vitest';
import type { DoorLinks } from '../../src/config';
import { welcome } from '../../src/door/copy';

const LINKS: DoorLinks = {
  form: 'https://forms.example/a',
  notion: 'https://notion.example/b',
  infocomTeam: 'https://t.example/+c',
  operationsTeam: 'https://t.example/+d',
  infocomContent: 'https://t.example/+e',
  itTeam: 'https://t.example/+f',
};
const first = <T>(variants: readonly T[]): T => variants[0]!;

describe('welcome', () => {
  it('points each step at the link it was given, in both languages', () => {
    const text = welcome('@amina', first, LINKS);

    for (const [label, url] of [
      ['Google-formani', LINKS.form],
      ['Notion', LINKS.notion],
      ['InfoCom Team', LINKS.infocomTeam],
      ['Operations Team', LINKS.operationsTeam],
      ['InfoCom Content', LINKS.infocomContent],
      ['Germany IT Team', LINKS.itTeam],
    ] as const) {
      expect(text).toContain(`<a href="${url}">${label}</a>`);
    }
    expect(text).toContain(`<a href="${LINKS.form}">Google Form</a>`);
    expect(text.split(LINKS.itTeam)).toHaveLength(3);
  });

  it('escapes a link before it goes into the attribute', () => {
    const text = welcome('@amina', first, { ...LINKS, form: 'https://forms.example/a?x=1&y=2' });

    expect(text).toContain('<a href="https://forms.example/a?x=1&amp;y=2">Google Form</a>');
  });
});
