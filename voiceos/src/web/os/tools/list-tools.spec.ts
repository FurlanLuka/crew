import { describe, expect, it } from 'bun:test';
import { summary, task } from '../spec-fixtures.js';
import { allTasks, findSessions, needsYou, sessionsList } from './list-tools.js';
import { TOOL } from '../../../shared/os-tools.js';
import { byId, fakeApi, ids, OVERVIEW_READS, overview } from './tool-fixtures.js';

describe('the lists', () => {
	it('all tasks → a row per open task opening its task view as a new group, a start for one not started', async () => {
		const { api } = fakeApi(OVERVIEW_READS);
		const data = await allTasks.load({ fields: {}, api });
		const actions = allTasks.actions({ data, fields: {} });

		expect(byId(actions, 'open:store-front/main#2')).toMatchObject({
			tool: TOOL.task,
			placement: 'new',
		});
		expect(ids(actions)).toContain('start:store-front/main#1');
		expect(allTasks.describe({ data, fields: {} }).speech).toBe('2 open tasks, 1 needs you.');
	});

	it('sessions → the workstreams and plain sessions, each opening its session', async () => {
		const { api } = fakeApi(OVERVIEW_READS);
		const data = await sessionsList.load({ fields: {}, api });

		expect(byId(sessionsList.actions({ data, fields: {} }), 'open:store-front/main')).toMatchObject(
			{ tool: TOOL.session },
		);
	});

	it('sessions → the groups said by name; one group, or all, shown in place', async () => {
		const { api } = fakeApi({
			...OVERVIEW_READS,
			sessions: {
				sessions: [
					...OVERVIEW_READS.sessions.sessions,
					summary('crew/main', { isActive: false, status: 'stopped' }),
				],
			},
			groups: {
				groups: [
					{
						id: 'g1',
						name: 'work',
						color: 'blue',
						members: ['store-front/main', 'chat/notes'],
						size: 2,
					},
				],
				active: ['store-front/main', 'chat/notes'],
			},
		});
		const data = await sessionsList.load({ fields: {}, api });
		const described = sessionsList.describe({ data, fields: {} });
		const actions = sessionsList.actions({ data, fields: {} });

		expect(described.speech).toBe('2 active sessions in 1 group: work.');
		expect(described.context).toMatchObject({ groups: ['work'], hiddenInactive: 1 });
		expect(byId(actions, 'group:g1')).toMatchObject({
			label: 'Show only the work group',
			tool: TOOL.sessions,
			args: { group: 'g1' },
			placement: 'replace',
		});
		expect(byId(actions, 'all')).toMatchObject({ args: { all: true }, placement: 'replace' });
		expect(ids(actions)).not.toContain('active');

		const one = await sessionsList.load({ fields: { group: 'work' }, api });

		expect(sessionsList.describe({ data: one, fields: { group: 'work' } })).toMatchObject({
			title: 'work',
			speech: '2 sessions in work.',
		});
		expect(ids(sessionsList.actions({ data: one, fields: { group: 'work' } }))).toContain('active');

		const all = await sessionsList.load({ fields: { all: true }, api });

		expect(all.groups.map((group) => group.head)).toEqual(['work', 'This Mac · inactive']);
	});

	it('sessions → a group asked for that is none says so', async () => {
		const { api } = fakeApi(OVERVIEW_READS);
		const data = await sessionsList.load({ fields: { group: 'holiday' }, api });

		expect(sessionsList.describe({ data, fields: { group: 'holiday' } }).speech).toBe(
			'No group is called holiday, so here are all of them. 2 active sessions.',
		);
	});

	it("needs you → a failing server opens its workstream's session, a task its own view", async () => {
		const { api } = fakeApi(OVERVIEW_READS);
		const data = await needsYou.load({ fields: {}, api });
		const actions = needsYou.actions({ data, fields: {} });

		expect(byId(actions, 'open:server:store-front/main:api')).toMatchObject({
			tool: TOOL.session,
			args: { ref: 'store-front/main' },
			placement: 'new',
		});
		expect(byId(actions, 'open:task:store-front/main#2')).toMatchObject({ tool: TOOL.task });
	});

	it('needs you in play → a link to another session or task still opens through it', async () => {
		const { api } = fakeApi(OVERVIEW_READS);
		const data = await needsYou.load({ fields: {}, api });
		const actions = ids(needsYou.actions({ data, fields: {} }));

		expect(actions).toContain('open_session');
		expect(actions).toContain('open_task');
	});

	it('all tasks → “close task 4” is there for a number only one workstream has, never one at work', async () => {
		const inOther = { workstream: 'store-api/main' };
		const { api } = fakeApi({
			...OVERVIEW_READS,
			tasks: {
				tasks: [
					task(1),
					task(1, { ref: 'store-api/main#1', ...inOther }),
					task(4, { ref: 'store-api/main#4', ...inOther }),
					task(5, { isRunning: true }),
				],
			},
		});
		const data = await allTasks.load({ fields: {}, api });
		const closing = ids(allTasks.actions({ data, fields: {} })).filter((id) =>
			id.startsWith('close_now:'),
		);

		expect(closing).toEqual(['close_now:store-api/main#4']);
	});

	it('a name → every session holding it by name or ref and every open task by title, any case', () => {
		expect(findSessions(overview(), 'STORE').map((each) => each.ref)).toEqual(['store-front/main']);
		expect(findSessions(overview(), 'main').map((each) => each.ref)).toEqual(['store-front/main']);
		expect(findSessions(overview(), 'task 2').map((each) => each.ref)).toEqual([
			'store-front/main#2',
		]);
		expect(findSessions(overview(), 'notes').map((each) => each.ref)).toEqual(['chat/notes']);
		expect(findSessions(overview(), '  ')).toEqual([]);
	});

	describe('Setup, by a name', () => {
		const setup = summary('setup', { kind: 'setup', label: 'Setup' });
		const crew = summary('vm1:crew/main', { label: 'crew/main' });
		const docs = summary('crew-docs/main', { label: 'crew-docs', isActive: false });
		const named = summary('store/set-up', { label: 'store/set-up' });
		const tasks = [task(1, { title: 'Update the crew setup docs' })];

		it.each([
			['Setup', [setup, crew], ['setup']],
			['the set up session', [setup, crew], ['setup']],
			['Crew', [setup, docs], ['setup']],
			['the crew session', [setup, docs], ['setup']],
			['crew', [setup, crew, docs], ['vm1:crew/main']],
			['the crew session', [setup, crew], ['vm1:crew/main']],
			['crew docs', [setup, docs], ['crew-docs/main']],
			['set up', [setup, named, crew], ['setup', 'store/set-up']],
			['signals', [setup], []],
		])('“%s” → %#', (name, sessions, refs) => {
			expect(findSessions(overview({ sessions, tasks }), name).map((each) => each.ref)).toEqual(
				refs,
			);
		});
	});

	it("a task number said → the tasks whose ref holds it, the workstream's name alone never", () => {
		expect(findSessions(overview(), 'main#1').map((each) => each.ref)).toEqual([
			'store-front/main#1',
		]);
	});
});
