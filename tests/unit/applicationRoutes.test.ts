import { describe, expect, it } from 'vitest';
import { loadApplicationRoutes, parseApplicationRoutes, recipientsFor } from '../../src/applications/routes';
import { People } from '../../src/people';

const PEOPLE = new People([
  { name: 'Amina', telegramId: 7001, linearEmail: 'amina@uzsu.example' },
  { name: 'Bek', telegramId: 7002, linearEmail: 'bek@uzsu.example' },
]);

const parse = (value: unknown) => parseApplicationRoutes(JSON.stringify(value), { people: PEOPLE });

describe('the application routes file', () => {
  it('parses a route and finds its recipients by branch and team', () => {
    const routes = parse([
      { branch: 'germany', team: 'it', telegramIds: [7001] },
      { branch: 'uk', team: 'infocom', telegramIds: [7001, 7002] },
    ]);
    expect(routes).toEqual([
      { branch: 'germany', team: 'it', telegramIds: [7001] },
      { branch: 'uk', team: 'infocom', telegramIds: [7001, 7002] },
    ]);
    expect(recipientsFor(routes, 'uk', 'infocom')).toEqual([7001, 7002]);
    expect(recipientsFor(routes, 'germany', 'operations')).toEqual([]);
  });

  it('rejects a team outside the taxonomy, naming the rule and index only', () => {
    let message = '';
    try {
      parse([{ branch: 'germany', team: 'secret_team', telegramIds: [7001] }]);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toBe('config/application-routes.json: 0.team: team must be one of leadership, operations, infocom, finance_cooperation, it');
  });

  it('rejects a branch outside the taxonomy', () => {
    expect(() => parse([{ branch: 'france', team: 'it', telegramIds: [7001] }])).toThrow(/0\.branch: branch must be one of germany, uk/);
  });

  it('rejects a recipient who is not in people.json, without echoing the id', () => {
    let message = '';
    try {
      parse([{ branch: 'germany', team: 'it', telegramIds: [7001, 9999] }]);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toBe('config/application-routes.json: 0.telegramIds: every telegramId must be a person in people.json');
    expect(message).not.toContain('9999');
  });

  it('rejects a duplicate branch and team', () => {
    expect(() =>
      parse([
        { branch: 'germany', team: 'it', telegramIds: [7001] },
        { branch: 'germany', team: 'it', telegramIds: [7002] },
      ]),
    ).toThrow('config/application-routes.json: 1: branch and team are listed twice');
  });

  it('rejects an empty recipient list and invalid JSON', () => {
    expect(() => parse([{ branch: 'germany', team: 'it', telegramIds: [] }])).toThrow(/telegramIds must list at least one Telegram id/);
    expect(() => parseApplicationRoutes('{', { people: PEOPLE })).toThrow('config/application-routes.json: is not valid JSON');
  });

  it('turns alerts off when the file is missing', () => {
    expect(loadApplicationRoutes({ people: PEOPLE }, 'config/does-not-exist.json')).toBeNull();
  });
});
