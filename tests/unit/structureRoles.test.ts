import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { DEFAULT_MODEL } from '../../src/config';
import { createLogger } from '../../src/logger';
import { SpendLedger } from '../../src/model/spend';
import { runStructureRolesTick, STRUCTURE_ROLES_TOOL } from '../../src/structure/roles';
import { tools, text, ScriptedModel } from '../helpers/fakeModel';
import { knowledgePage } from '../helpers/fakeNotion';
import { MemoryStore } from '../helpers/memoryStore';

const NOW = new Date('2026-12-18T10:00:00.000Z');
const DE_EDITED = new Date('2026-12-17T08:00:00.000Z');
const MERMAID = 'flowchart TD\n  Ops[Operations Executive:<br/>Jane Doe]\n  InfoCom[InfoCom Executive:<br/>Vacant]';

function setup() {
  const logs: string[] = [];
  const logger = createLogger(
    'trace',
    new Writable({
      write(chunk: Buffer | string, _encoding, cb) {
        logs.push(chunk.toString());
        cb();
      },
    }),
  );
  const store = new MemoryStore();
  const model = new ScriptedModel();
  const state = { now: NOW };
  const spend = new SpendLedger({ store, clock: () => state.now, logger, budgetsUsd: { exec: 10, member: 10 } });
  return { store, model, state, logs, logger, spend };
}

function addStructurePage(store: MemoryStore, workspace: 'DE' | 'UK', editedAt: Date, text: string): void {
  void store.upsertKnowledgePage(
    knowledgePage({
      id: `${workspace.toLowerCase()}-structure`,
      workspace,
      title: 'Structure',
      text,
      editedAt,
      syncedAt: editedAt,
    }),
  );
}

const role = (over: Partial<Record<string, unknown>> = {}) => ({
  name: 'Jane Doe',
  branch: 'DE',
  team: 'operations',
  role: 'Operations Executive',
  level: 'executive',
  toConfirm: false,
  ...over,
});

describe('structure roles extraction', () => {
  it('extracts roles from a Mermaid sample, skips vacant, uses the default model and records usage', async () => {
    const { store, model, state, logs, logger, spend } = setup();
    addStructurePage(store, 'DE', DE_EDITED, MERMAID);
    const jane = (await store.insertRegisterPerson({ name: 'Jane Doe', source: 'card', now: NOW }))!;
    model.script(
      tools({
        name: STRUCTURE_ROLES_TOOL,
        input: {
          roles: [
            role(),
            { name: 'Vacant', branch: 'DE', team: 'infocom', role: 'InfoCom Executive', level: 'executive', toConfirm: false },
            { name: 'Omar Yusuf (to confirm)', branch: 'DE', team: 'it', role: 'Head of IT', level: 'head-of-office', toConfirm: false },
          ],
        },
      }),
    );

    await runStructureRolesTick({ store, model, spend, clock: () => state.now, logger });

    expect(model.requests).toHaveLength(1);
    const request = model.requests[0]!;
    expect(request.model).toBe(DEFAULT_MODEL);
    expect(request.model).toBe('claude-haiku-5-5');
    expect(request.max_tokens).toBe(8000);
    expect(request.tools).toHaveLength(1);
    expect(request.tools![0]).toMatchObject({ name: STRUCTURE_ROLES_TOOL });
    expect(JSON.stringify(request.messages)).toContain('Operations Executive:<br/>Jane Doe');
    expect(JSON.stringify(request.tool_choice)).toContain(STRUCTURE_ROLES_TOOL);

    const rows = await store.listStructureRoles('DE');
    expect(rows.map((row) => [row.name, row.branch, row.team, row.role, row.level, row.toConfirm, row.registerPersonId])).toEqual([
      ['Jane Doe', 'DE', 'operations', 'Operations Executive', 'executive', false, jane.id],
      ['Omar Yusuf', 'DE', 'it', 'Head of IT', 'head-of-office', true, null],
    ]);
    expect(rows.every((row) => row.pageEditedAt.getTime() === DE_EDITED.getTime())).toBe(true);
    expect(rows.every((row) => row.extractedAt.getTime() === NOW.getTime())).toBe(true);

    expect(store.usage).toHaveLength(1);
    expect(store.usage[0]).toMatchObject({ pool: 'exec', telegramUserId: 0, model: 'claude-haiku-5-5', inputTokens: 1000, outputTokens: 100 });
    expect(store.usage[0]!.costMicroUsd).toBeGreaterThan(0);

    const log = logs.join('');
    expect(log).toContain('"event":"structure_roles_synced"');
    expect(log).toContain('"rows":2');
    expect(log).toContain('"matched":1');
    expect(log).toContain('"unmatched":1');
    expect(log).not.toContain('Jane Doe');
    expect(log).not.toContain('Omar Yusuf');
  });

  it('reads the UK page prose for the Global Chairperson into UK workspace rows', async () => {
    const { store, model, state, logger, spend } = setup();
    addStructurePage(store, 'UK', DE_EDITED, 'The Global Chairperson is Jane Doe. She leads the network.');
    model.script(
      tools({
        name: STRUCTURE_ROLES_TOOL,
        input: {
          roles: [role({ branch: 'Global', team: 'leadership', role: 'Global Chairperson', level: 'chairperson' })],
        },
      }),
    );

    await runStructureRolesTick({ store, model, spend, clock: () => state.now, logger });

    const rows = await store.listStructureRoles('UK');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ workspace: 'UK', name: 'Jane Doe', branch: 'Global', team: 'leadership', role: 'Global Chairperson', level: 'chairperson' });
    expect(await store.listStructureRoles('DE')).toEqual([]);
    expect(JSON.stringify(model.requests[0]!.messages)).toContain('The Global Chairperson is Jane Doe');
  });

  it('matches by normalized name only when the match is unique', async () => {
    const { store, model, state, logs, logger, spend } = setup();
    addStructurePage(store, 'DE', DE_EDITED, MERMAID);
    const jane = (await store.insertRegisterPerson({ name: 'Jane Doe', source: 'card', now: NOW }))!;
    await store.insertRegisterPerson({ name: 'Sam Lee', source: 'card', now: NOW });
    await store.insertRegisterPerson({ name: 'Sam  Lee', source: 'card', now: NOW });
    model.script(
      tools({
        name: STRUCTURE_ROLES_TOOL,
        input: {
          roles: [
            role({ name: 'jane doe' }),
            role({ name: 'Sam Lee' }),
            role({ name: 'Nobody Here' }),
          ],
        },
      }),
    );

    await runStructureRolesTick({ store, model, spend, clock: () => state.now, logger });

    const rows = await store.listStructureRoles('DE');
    expect(rows.find((row) => row.name === 'jane doe')!.registerPersonId).toBe(jane.id);
    expect(rows.find((row) => row.name === 'Sam Lee')!.registerPersonId).toBeNull();
    expect(rows.find((row) => row.name === 'Nobody Here')!.registerPersonId).toBeNull();
    expect(logs.join('')).toContain('"matched":1');
    expect(logs.join('')).toContain('"unmatched":2');
  });

  it('keeps the old rows and logs structure_roles_failed when parsing fails or the answer is empty', async () => {
    const { store, model, state, logs, logger, spend } = setup();
    addStructurePage(store, 'DE', DE_EDITED, MERMAID);
    model.script(tools({ name: STRUCTURE_ROLES_TOOL, input: { roles: [role()] } }));
    await runStructureRolesTick({ store, model, spend, clock: () => state.now, logger });
    const old = await store.listStructureRoles('DE');
    expect(old).toHaveLength(1);

    // A changed page whose answer is not a tool call.
    const secondEdit = new Date('2026-12-17T09:00:00.000Z');
    addStructurePage(store, 'DE', secondEdit, `${MERMAID}\nmore`);
    model.script(text('I cannot read that.'));
    await runStructureRolesTick({ store, model, spend, clock: () => state.now, logger });
    expect(await store.listStructureRoles('DE')).toEqual(old);
    expect(logs.join('')).toContain('"event":"structure_roles_failed"');

    // A changed page whose tool input fails validation.
    const thirdEdit = new Date('2026-12-17T10:00:00.000Z');
    addStructurePage(store, 'DE', thirdEdit, `${MERMAID}\nchanged`);
    model.script(tools({ name: STRUCTURE_ROLES_TOOL, input: { roles: [role({ team: 'not-a-team' })] } }));
    await runStructureRolesTick({ store, model, spend, clock: () => state.now, logger });
    expect(await store.listStructureRoles('DE')).toEqual(old);

    // An empty list and a vacant-only list keep the old rows too.
    const fourthEdit = new Date('2026-12-17T11:00:00.000Z');
    addStructurePage(store, 'DE', fourthEdit, `${MERMAID}\nempty`);
    model.script(tools({ name: STRUCTURE_ROLES_TOOL, input: { roles: [] } }));
    await runStructureRolesTick({ store, model, spend, clock: () => state.now, logger });
    expect(await store.listStructureRoles('DE')).toEqual(old);

    const fifthEdit = new Date('2026-12-17T12:00:00.000Z');
    addStructurePage(store, 'DE', fifthEdit, `${MERMAID}\nvacant`);
    model.script(tools({ name: STRUCTURE_ROLES_TOOL, input: { roles: [role({ name: 'Vacant' })] } }));
    await runStructureRolesTick({ store, model, spend, clock: () => state.now, logger });
    expect(await store.listStructureRoles('DE')).toEqual(old);

    // A model error keeps the rows as well.
    const sixthEdit = new Date('2026-12-17T13:00:00.000Z');
    addStructurePage(store, 'DE', sixthEdit, `${MERMAID}\nerror`);
    model.script(new Error('model down'));
    await runStructureRolesTick({ store, model, spend, clock: () => state.now, logger });
    expect(await store.listStructureRoles('DE')).toEqual(old);
    expect(logs.join('')).toContain('structure_roles_failed');
  });

  it('keeps the old rows and logs structure_roles_truncated when the answer stops on max_tokens', async () => {
    const { store, model, state, logs, logger, spend } = setup();
    addStructurePage(store, 'DE', DE_EDITED, MERMAID);
    model.script(tools({ name: STRUCTURE_ROLES_TOOL, input: { roles: [role()] } }));
    await runStructureRolesTick({ store, model, spend, clock: () => state.now, logger });
    const old = await store.listStructureRoles('DE');
    expect(old).toHaveLength(1);

    const secondEdit = new Date('2026-12-17T09:00:00.000Z');
    addStructurePage(store, 'DE', secondEdit, `${MERMAID}\nchanged`);
    const truncated = tools({ name: STRUCTURE_ROLES_TOOL, input: { roles: [role({ name: 'Cut Off' })] } });
    truncated.stop_reason = 'max_tokens';
    model.script(truncated);

    await runStructureRolesTick({ store, model, spend, clock: () => state.now, logger });

    expect(await store.listStructureRoles('DE')).toEqual(old);
    const log = logs.join('');
    expect(log).toContain('"event":"structure_roles_truncated"');
    expect(log).not.toContain('Cut Off');
  });

  it('skips a workspace when two pages are titled Structure and logs structure_roles_ambiguous', async () => {
    const { store, model, state, logs, logger, spend } = setup();
    addStructurePage(store, 'DE', DE_EDITED, MERMAID);
    await store.upsertKnowledgePage(
      knowledgePage({
        id: 'de-structure-2',
        workspace: 'DE',
        title: 'Structure',
        text: 'Second page.',
        editedAt: DE_EDITED,
        syncedAt: DE_EDITED,
      }),
    );

    await runStructureRolesTick({ store, model, spend, clock: () => state.now, logger });

    expect(model.requests).toHaveLength(0);
    expect(await store.listStructureRoles('DE')).toEqual([]);
    expect(logs.join('')).toContain('"event":"structure_roles_ambiguous"');
  });

  it('matches the Structure title ignoring case and surrounding spaces', async () => {
    const { store, model, state, logs, logger, spend } = setup();
    await store.upsertKnowledgePage(
      knowledgePage({
        id: 'de-lower-structure',
        workspace: 'DE',
        title: '  STRUCTURE ',
        text: MERMAID,
        editedAt: DE_EDITED,
        syncedAt: DE_EDITED,
      }),
    );
    model.script(tools({ name: STRUCTURE_ROLES_TOOL, input: { roles: [role()] } }));

    await runStructureRolesTick({ store, model, spend, clock: () => state.now, logger });

    expect(model.requests).toHaveLength(1);
    expect(logs.join('')).not.toContain('structure_roles_ambiguous');
  });

  it('treats differently cased Structure titles in one workspace as ambiguous', async () => {
    const { store, model, state, logs, logger, spend } = setup();
    addStructurePage(store, 'DE', DE_EDITED, MERMAID);
    await store.upsertKnowledgePage(
      knowledgePage({
        id: 'de-lower-structure',
        workspace: 'DE',
        title: 'structure',
        text: MERMAID,
        editedAt: DE_EDITED,
        syncedAt: DE_EDITED,
      }),
    );

    await runStructureRolesTick({ store, model, spend, clock: () => state.now, logger });

    expect(model.requests).toHaveLength(0);
    expect(logs.join('')).toContain('"event":"structure_roles_ambiguous"');
  });

  it('runs again when the Structure page changes and once a day regardless', async () => {
    const { store, model, state, logger, spend } = setup();
    addStructurePage(store, 'DE', DE_EDITED, MERMAID);
    model.script(tools({ name: STRUCTURE_ROLES_TOOL, input: { roles: [role()] } }));

    await runStructureRolesTick({ store, model, spend, clock: () => state.now, logger });
    expect(model.requests).toHaveLength(1);

    // Same day, page unchanged: no new call.
    await runStructureRolesTick({ store, model, spend, clock: () => state.now, logger });
    expect(model.requests).toHaveLength(1);

    // Same day, page edited: a new run replaces the workspace's rows.
    const changedEdit = new Date('2026-12-17T09:00:00.000Z');
    addStructurePage(store, 'DE', changedEdit, `${MERMAID}\nchanged`);
    model.script(tools({ name: STRUCTURE_ROLES_TOOL, input: { roles: [role({ name: 'New Holder', role: 'Operations Executive' })] } }));
    await runStructureRolesTick({ store, model, spend, clock: () => state.now, logger });
    expect(model.requests).toHaveLength(2);
    const changed = await store.listStructureRoles('DE');
    expect(changed.map((row) => row.name)).toEqual(['New Holder']);
    expect(changed[0]!.pageEditedAt.getTime()).toBe(changedEdit.getTime());

    // The next Berlin day runs once regardless of any page change.
    state.now = new Date('2026-12-19T10:00:00.000Z');
    model.script(tools({ name: STRUCTURE_ROLES_TOOL, input: { roles: [role({ name: 'Daily Holder' })] } }));
    await runStructureRolesTick({ store, model, spend, clock: () => state.now, logger });
    expect(model.requests).toHaveLength(3);
    expect((await store.listStructureRoles('DE')).map((row) => row.name)).toEqual(['Daily Holder']);

    // Still the same day afterwards: no further call.
    await runStructureRolesTick({ store, model, spend, clock: () => state.now, logger });
    expect(model.requests).toHaveLength(3);
  });
});
