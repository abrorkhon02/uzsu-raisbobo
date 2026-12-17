import { describe, expect, it } from 'vitest';
import { summaryPlacement, summaryScope, type AskerRole } from '../../src/summaries/scope.js';

const DE_INFOCOM = { chatId: -100, branch: 'DE', team: 'infocom' } as const;
const UK_INFOCOM = { chatId: -200, branch: 'UK', team: 'infocom' } as const;
const DE_OPS = { chatId: -300, branch: 'DE', team: 'operations' } as const;

function role(partial: Partial<AskerRole>): AskerRole {
  return { branch: 'DE', team: 'infocom', level: 'executive', role: 'Head of Infocom', toConfirm: false, ...partial };
}
const asker = (roles: AskerRole[], memberOf: number[] = []) => ({ roles, memberOf: new Set(memberOf) });

describe('summaryScope', () => {
  it('lets the chairperson summarise every tagged chat', () => {
    const chair = asker([role({ branch: 'Global', team: 'leadership', level: 'chairperson', role: 'Chairperson' })]);
    expect(summaryScope(chair, UK_INFOCOM)).toEqual({ allowed: true });
    expect(summaryScope(chair, DE_OPS)).toEqual({ allowed: true });
  });

  it('lets a Global team exec summarise that team in every branch and nothing else', () => {
    const global = asker([role({ branch: 'Global', team: 'infocom', level: 'executive', role: 'Global InfoCom' })]);
    expect(summaryScope(global, DE_INFOCOM)).toEqual({ allowed: true });
    expect(summaryScope(global, UK_INFOCOM)).toEqual({ allowed: true });
    expect(summaryScope(global, DE_OPS)).toEqual({ allowed: false, reason: 'out_of_scope' });
  });

  it('lets a branch Sec Gen or Deputy summarise every chat of their branch only', () => {
    for (const title of ['Secretary-General', 'Deputy Secretary General', 'Sec Gen']) {
      const lead = asker([role({ team: 'leadership', level: 'branch-leadership', role: title })]);
      expect(summaryScope(lead, DE_OPS)).toEqual({ allowed: true });
      expect(summaryScope(lead, UK_INFOCOM)).toEqual({ allowed: false, reason: 'out_of_scope' });
    }
  });

  it('keeps other branch leadership to their own team', () => {
    const strategy = asker([role({ team: 'strategy', level: 'branch-leadership', role: 'Head of Strategy and Development' })]);
    expect(summaryScope(strategy, DE_OPS)).toEqual({ allowed: false, reason: 'out_of_scope' });
  });

  it('lets a branch team exec summarise their team in their branch only', () => {
    const exec = asker([role({})]);
    expect(summaryScope(exec, DE_INFOCOM)).toEqual({ allowed: true });
    expect(summaryScope(exec, UK_INFOCOM)).toEqual({ allowed: false, reason: 'out_of_scope' });
    expect(summaryScope(exec, DE_OPS)).toEqual({ allowed: false, reason: 'out_of_scope' });
  });

  it('lets an officer summarise only team chats they are a member of', () => {
    const officer = (memberOf: number[]) => asker([role({ level: 'officer', role: 'Designer' })], memberOf);
    expect(summaryScope(officer([-100]), DE_INFOCOM)).toEqual({ allowed: true });
    expect(summaryScope(officer([]), DE_INFOCOM)).toEqual({ allowed: false, reason: 'out_of_scope' });
  });

  it('gives an unconfirmed role or a head of office only the membership path', () => {
    const unconfirmed = asker([role({ toConfirm: true })]);
    expect(summaryScope(unconfirmed, DE_INFOCOM)).toEqual({ allowed: false, reason: 'out_of_scope' });
    const office = asker([role({ level: 'head-of-office', role: 'Head of Office' })], [-100]);
    expect(summaryScope(office, DE_INFOCOM)).toEqual({ allowed: true });
  });

  it('refuses anyone without a role, even a member of the chat', () => {
    expect(summaryScope(asker([], [-100]), DE_INFOCOM)).toEqual({ allowed: false, reason: 'no_role' });
  });

  it('refuses an untagged chat to everyone but the Chairperson', () => {
    const chair = asker([role({ branch: 'Global', team: 'leadership', level: 'chairperson', role: 'Chairperson' })]);
    const deLead = asker([role({ branch: 'DE', team: 'leadership', level: 'branch-leadership', role: 'Secretary General' })], [-400]);
    expect(summaryScope(chair, { chatId: -400 })).toEqual({ allowed: true });
    expect(summaryScope(deLead, { chatId: -400 })).toEqual({ allowed: false, reason: 'untagged' });
    expect(summaryScope(deLead, { chatId: -400, branch: 'DE' })).toEqual({ allowed: false, reason: 'untagged' });
  });

  it('gives an unconfirmed Chairperson role no grant', () => {
    const unconfirmed = asker([role({ branch: 'Global', team: 'leadership', level: 'chairperson', role: 'Chairperson', toConfirm: true })]);
    expect(summaryScope(unconfirmed, DE_INFOCOM)).toEqual({ allowed: false, reason: 'out_of_scope' });
  });
});

describe('summaryPlacement', () => {
  it('answers here only in the private chat or the summarised chat', () => {
    expect(summaryPlacement({ currentChatId: 7, askerId: 7, targetChatId: -100 })).toBe('here');
    expect(summaryPlacement({ currentChatId: -100, askerId: 7, targetChatId: -100 })).toBe('here');
    expect(summaryPlacement({ currentChatId: -500, askerId: 7, targetChatId: -100 })).toBe('private');
  });
});
