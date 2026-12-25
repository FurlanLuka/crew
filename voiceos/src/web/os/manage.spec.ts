import { describe, expect, it } from 'bun:test';
import { toGroupDetails, toManageAnswer, toSessionDetails, toStartOptions } from './manage.js';
import { summary } from './spec-fixtures.js';
import { overview } from './tools/tool-fixtures.js';

const signals = summary('vm1:signals/wrk1', { label: 'signals' });
const crew = summary('crew/main', { label: 'crew', isActive: false, status: 'stopped' });
const WORK = {
	id: 'g1',
	name: 'work',
	color: 'blue' as const,
	members: ['store-front/main'],
	size: 1,
};

const seeded = overview({
	sessions: [...overview().sessions, signals, crew],
	groups: [{ ...WORK, members: ['store-front/main', 'chat/notes'], size: 2 }],
});

describe('toSessionDetails', () => {
	it('an active one in a group → its group, the groups, and the ungrouped ones a new group can start with', () => {
		const details = toSessionDetails(seeded, 'store-front/main');

		expect(details).toMatchObject({
			label: 'store-front',
			isActive: true,
			isPlain: false,
			group: { id: 'g1', name: 'work', size: 2 },
		});
		expect(details?.others.map((each) => each.ref)).toEqual(['vm1:signals/wrk1']);
	});

	it('gone, or a task → null', () => {
		expect(toSessionDetails(seeded, 'gone/main')).toBeNull();
		expect(toSessionDetails(seeded, 'store-front/main#1')).toBeNull();
	});

	it('its machine out of reach → offline, with why', () =>
		expect(toSessionDetails(seeded, 'vm1:signals/wrk1')).toMatchObject({
			isOffline: true,
			offlineDetail: 'no route',
		}));

	it('stopped by itself → what it said; stopped because it is inactive → no crash', () => {
		const crashed = overview({
			sessions: [summary('a/main', { status: 'stopped', error: 'exit 1' })],
		});

		expect(toSessionDetails(crashed, 'a/main')?.crash).toBe('exit 1');
		expect(toSessionDetails(seeded, 'crew/main')?.crash).toBeNull();
	});

	it('two sessions with one label → the others are told apart by machine', () => {
		const twins = overview({
			sessions: [
				summary('a/main'),
				summary('api/main', { label: 'api' }),
				summary('vm1:api/main', { label: 'api' }),
			],
		});
		const labels = toSessionDetails(twins, 'a/main')?.others.map((each) => each.label) ?? [];

		expect(new Set(labels).size).toBe(2);
		expect(labels[1]).toBe('api · studio-mini');
	});
});

describe('toGroupDetails', () => {
	it('one on a machine out of reach → not a member shown, still counted', () => {
		const away = overview({ groups: [{ ...WORK, members: ['chat/notes'], size: 2 }] });

		expect(toGroupDetails(away, 'g1')).toMatchObject({ size: 2, members: [{ ref: 'chat/notes' }] });
	});

	it('its members in order; one no longer listed is left out', () => {
		const gone = overview({ groups: [{ ...WORK, members: ['chat/notes', 'gone/main'], size: 2 }] });

		expect(toGroupDetails(gone, 'g1')?.members.map((each) => each.ref)).toEqual(['chat/notes']);
		expect(toGroupDetails(gone, 'g9')).toBeNull();
	});
});

describe('toStartOptions', () => {
	it('more than one machine → pick first; only this Mac → it is picked', () => {
		expect(toStartOptions(seeded, {}).machine).toBeNull();
		expect(toStartOptions(overview({ machines: [] }), {}).machine?.id).toBe('local');
	});

	it('a machine by id or as said → what is inactive there', () => {
		expect(toStartOptions(seeded, { machine: 'local' }).inactive.map((each) => each.ref)).toEqual([
			'crew/main',
		]);
		expect(toStartOptions(seeded, { machine: 'Studio Mini' }).machine).toMatchObject({
			id: 'vm1',
			isOffline: true,
			detail: 'no route',
		});
	});

	it('a machine nobody has → said, and still a pick', () =>
		expect(toStartOptions(seeded, { machine: 'attic' })).toMatchObject({
			machine: null,
			missing: 'attic',
		}));
});

describe('toManageAnswer', () => {
	it('one match → it; its exact name wins over one that only holds it', () => {
		const both = overview({
			sessions: [
				summary('a/main', { label: 'signals' }),
				summary('b/main', { label: 'signals two' }),
			],
		});

		expect(
			toManageAnswer(both, { verb: 'deactivate', named: 'signals' }).matches.map(
				(each) => each.ref,
			),
		).toEqual(['a/main']);
	});

	it('the same name on two machines → both; a machine named → that one', () => {
		const twins = overview({
			sessions: [
				summary('api/main', { label: 'api', isActive: false }),
				summary('vm1:api/main', { label: 'api', isActive: false }),
			],
		});

		expect(toManageAnswer(twins, { verb: 'activate', named: 'api' }).matches).toHaveLength(2);
		expect(
			toManageAnswer(twins, {
				verb: 'activate',
				named: 'api',
				machine: 'studio mini',
			}).matches.map((each) => each.ref),
		).toEqual(['vm1:api/main']);
	});

	it.each([
		[{ verb: 'activate', named: 'nothing' }, 'No session is called nothing.'],
		[{ verb: 'activate', named: 'store front' }, 'store-front is already active.'],
		[{ verb: 'deactivate', named: 'crew' }, 'crew is not active.'],
		[{ verb: 'activate', named: 'crew', machine: 'attic' }, 'No machine is called attic.'],
		[
			{ verb: 'group', named: 'signals', to: 'garden' },
			"No group is called garden. A new one is made from a session's details.",
		],
	] as const)('%j → why not', (request, problem) =>
		expect(toManageAnswer(seeded, request)).toMatchObject({ matches: [], problem }),
	);

	it('a rename with no new name, a group with none → what to say', () => {
		expect(toManageAnswer(seeded, { verb: 'rename', named: 'signals' }).problem).toStartWith('Say');
		expect(toManageAnswer(seeded, { verb: 'group', named: 'signals' }).problem).toStartWith('Say');
	});

	it('a group as said → that group', () =>
		expect(toManageAnswer(seeded, { verb: 'group', named: 'signals', to: 'Work' })).toMatchObject({
			group: { id: 'g1' },
			problem: null,
		}));
});
