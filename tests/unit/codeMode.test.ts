import { describe, expect, it } from 'vitest';
import { codeMode, PLAIN_FALLBACK, sanitizePlain, type CodeModeInput } from '../../src/code/mode';

const base: CodeModeInput = { exec: false, itMember: false, privateChat: false, itGroup: false };

describe('codeMode', () => {
  it('gives leadership a technical answer in a private chat', () => {
    expect(codeMode({ ...base, exec: true, privateChat: true })).toBe('technical');
  });

  it('gives leadership a technical answer in an IT exec group', () => {
    expect(codeMode({ ...base, exec: true, itGroup: true })).toBe('technical');
  });

  it('gives leadership a plain answer in a leadership exec group, where officers read the reply', () => {
    expect(codeMode({ ...base, exec: true, itGroup: false })).toBe('plain');
  });

  it('gives leadership a plain answer in a member group', () => {
    expect(codeMode({ ...base, exec: true })).toBe('plain');
  });

  it('gives an IT-group member a technical answer in a private chat and in an IT exec group', () => {
    expect(codeMode({ ...base, itMember: true, privateChat: true })).toBe('technical');
    expect(codeMode({ ...base, itMember: true, itGroup: true })).toBe('technical');
  });

  it('gives an IT-group member a plain answer in a leadership exec group', () => {
    expect(codeMode({ ...base, itMember: true, itGroup: false })).toBe('plain');
  });

  it('gives an IT-group member a plain answer in a member group', () => {
    expect(codeMode({ ...base, itMember: true })).toBe('plain');
  });

  it('gives a person outside leadership and the IT groups a plain answer everywhere', () => {
    expect(codeMode({ ...base, privateChat: true })).toBe('plain');
    expect(codeMode({ ...base, itGroup: true })).toBe('plain');
  });
});

describe('sanitizePlain', () => {
  const cases: [string, string, string][] = [
    ['fenced code', 'Members scan a code at the door.\n```ts\nconst x = 1;\n```\nThen they are let in.', 'const x'],
    ['inline code', 'The page shows the `memberStatus` to the member.', 'memberStatus'],
    ['a file path', 'Everyone can scan the pass, handled in src/verify/scan.ts today.', 'src/verify'],
    ['a bare file name', 'The pass is made by builder.tsx for each member.', 'builder.tsx'],
    ['a URL', 'Members open the page in their browser after they have signed in at https://verify.example.com/app and they can see the pass there.', 'example.com'],
    ['a host name', 'Members open the page in their browser after they have signed in at verify.example.com and they can see the pass there.', 'example.com'],
    ['an IP', 'The pass page is available to every member at all times of the day, it runs on 10.0.0.12:3000 for them.', '10.0.0'],
    ['an UPPER_SNAKE name', 'The pass lasts as long as MEMBER_PASS_TTL says, which is a year.', 'MEMBER_PASS_TTL'],
    ['a camelCase name', 'The pass is signed by makeSignedPass for each member.', 'makeSignedPass'],
    ['a PascalCase name', 'The pass is signed by PassSigner for each member.', 'PassSigner'],
    ['a dotted call', 'The pass is signed by pass.sign() for each member.', 'pass.sign'],
    ['a token', 'The access to the system is protected in several ways that are not shown here, and a long secret value ghp_abcdefghijklmnopqrstuvwxyz0123456789 is never shown to members.', 'ghp_'],
  ];

  for (const [label, input, gone] of cases) {
    it(`removes ${label}`, () => {
      const out = sanitizePlain(input);
      expect(out).not.toContain(gone);
      expect(out).not.toBe(PLAIN_FALLBACK);
    });
  }

  it('leaves plain prose and the product names untouched', () => {
    const prose = 'UzSU members get a pass in the app. RaisBobo answers questions in Telegram, e.g. about events. The pass is valid for a year.';
    expect(sanitizePlain(prose)).toBe(prose);
  });

  it('returns the fixed line when more than 30% was removed', () => {
    const technical = '`const secret = makeSignedPass(member)` src/verify/scan.ts MEMBER_PASS_TTL pass.sign() ok';
    expect(sanitizePlain(technical)).toBe(PLAIN_FALLBACK);
  });

  it('returns the fixed line for an empty answer', () => {
    expect(sanitizePlain('')).toBe(PLAIN_FALLBACK);
  });
});
