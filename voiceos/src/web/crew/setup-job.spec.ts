import { describe, expect, it } from 'bun:test';
import type { StreamItem } from '../../shared/protocol.js';
import { findSetupJob, joinStream, settleJob } from './setup-job.js';

let next = 0;
const ran = (command: string): StreamItem => ({
	id: `t${next++}`,
	at: 0,
	kind: 'tool',
	name: 'Bash',
	summary: `run ${command}`,
});
const answered = (ok = true): StreamItem => ({
	id: `r${next++}`,
	at: 0,
	kind: 'tool_result',
	ok,
	summary: '',
});
const said = (text: string): StreamItem => ({ id: `u${next++}`, at: 0, kind: 'user', text });

const jobOf = (stream: StreamItem[]) => {
	const job = findSetupJob(stream);

	return job && { machine: job.machine, repos: job.repos, ref: job.ref, isCurrent: job.isCurrent };
};

const onMac = { machine: null, ref: null, repos: [], isCurrent: true };

describe('findSetupJob', () => {
	it.each([
		['crew add repo store-front --path=/code/store-front', { repos: ['store-front'] }],
		[
			'crew add project store-front git@github.com:acme/store-front.git',
			{ repos: ['store-front'] },
		],
		['crew dev setup store-front --port=5173 --apply', { repos: ['store-front'] }],
		['crew check repo store-front --wait', { repos: ['store-front'] }],
		['crew add workstream store-front/main store-front --wait', { ref: 'store-front/main' }],
		['crew add repo store-front/main store-api', { ref: 'store-front/main' }],
		['crew setup store-front/main', { ref: 'store-front/main' }],
		['crew setup store-front', { ref: 'store-front' }],
		['crew add project https://github.com/acme/store-front.git', { repos: ['store-front'] }],
		['crew add repo git@github.com:acme/store-front.git', { repos: ['store-front'] }],
		[
			'crew add repo store-front --path=/c && crew check repo store-fr…',
			{ repos: ['store-front'] },
		],
		[
			'crew server machines run vm1 -- add repo signals git@github.com:acme/signals.git',
			{ machine: 'vm1', repos: ['signals'] },
		],
	])('%s → it', (command, job) => expect(jobOf([ran(command)])).toEqual({ ...onMac, ...job }));

	it.each([
		'crew add project --scan --json',
		'crew ls repos --json',
		'crew help add repo',
		'crew check repo store-front --status',
		'crew add workstream store-front/main store-front --dry-run',
		'crew setup status store-front/main',
		'crew dev check store-front/main',
		'crew dev start store-front/main',
		'ls ~/code/store-front',
	])('%s → nothing is being set up', (command) => expect(jobOf([ran(command)])).toBeNull());

	it('a repo, then its workstream → one job, with the line it began at', () => {
		const first = ran('crew add repo store-front --path=/c && crew check repo store-front --wait');
		const stream = [first, ran('crew add workstream store-front/main store-front --wait')];

		expect(findSetupJob(stream)).toEqual({
			...onMac,
			id: first.id,
			repos: ['store-front'],
			ref: 'store-front/main',
		});
	});

	it('its workstream made a message later → its repo is still in it', () => {
		const stream = [
			ran('crew add repo store-front --path=/c'),
			said('yes, go on'),
			ran('crew add workstream store-front/main store-front store-api'),
		];

		expect(jobOf(stream)).toEqual({ ...onMac, repos: ['store-front'], ref: 'store-front/main' });
	});

	it('something said since → no longer what Setup does now', () => {
		const stream = [ran('crew add repo store-front --path=/c'), said('thanks')];

		expect(jobOf(stream)).toEqual({ ...onMac, repos: ['store-front'], isCurrent: false });
	});

	it.each([
		['its workstream', 'crew rm workstream store-front/main'],
		['its project', 'crew rm store-front'],
	])('%s removed → nothing is left to show', (_, command) => {
		const stream = [
			ran('crew add repo store-front --path=/c'),
			ran('crew add workstream store-front/main store-front'),
			said('remove it'),
			ran(command),
			answered(),
		];

		expect(jobOf(stream)).toBeNull();
	});

	it('a removal only previewed, or of something else → it stays', () => {
		const stream = [
			ran('crew add repo store-front --path=/c'),
			ran('crew rm repo store-front --dry-run'),
			ran('crew rm repo signals'),
			answered(),
		];

		expect(jobOf(stream)).toEqual({ ...onMac, repos: ['store-front'] });
	});

	it('added again after its removal → a job of its own', () => {
		const again = ran('crew add repo store-front --path=/c');
		const stream = [
			ran('crew add repo store-front --path=/c'),
			ran('crew rm repo store-front'),
			answered(),
			said('add it again'),
			again,
		];

		expect(findSetupJob(stream)?.id).toBe(again.id);
	});

	const both = [
		ran('crew add repo store-front --path=/c'),
		ran('crew add repo store-api --path=/d'),
		ran('crew add workstream store-front/main store-front store-api'),
	];
	const whole = {
		...onMac,
		repos: ['store-front', 'store-api'],
		ref: 'store-front/main',
	};

	it.each([
		['a value', 'crew rm binding store-front API_URL', whole],
		['a workstream value', 'crew rm override store-front/main API_URL', whole],
		[
			'one of its repos',
			'crew rm repo store-front/main store-api',
			{ ...whole, repos: ['store-front'] },
		],
		[
			'one of its repos, the old way',
			'crew rm workspace store-front store-api',
			{ ...whole, repos: ['store-front'] },
		],
		['a repo of another workstream', 'crew rm repo store-front/wrk1 store-api', whole],
		['on another machine', 'crew server machines run vm1 -- rm workstream store-front/main', whole],
	])('%s removed → the job stays', (_, command, job) =>
		expect(jobOf([...both, ran(command), answered()])).toEqual(job),
	);

	it.each([
		['refused', [answered(false)]],
		['not answered yet', []],
	])('its removal %s → it stays', (_, answers) =>
		expect(jobOf([...both, ran('crew rm workstream store-front/main'), ...answers])).toEqual(whole),
	);

	it('set up again by its project alone, then removed → gone', () => {
		const stream = [
			ran('crew setup store-front'),
			ran('crew rm workstream store-front/main'),
			answered(),
		];

		expect(jobOf(stream)).toBeNull();
		expect(jobOf([...both, ran('crew setup store-front')])?.ref).toBe('store-front/main');
	});

	it('renamed → followed under its new name', () => {
		const renamed = ran('crew rename workstream store-front/main billing');

		expect(jobOf([...both, renamed, answered()])?.ref).toBe('store-front/billing');
	});

	it('an allowed call sent again, another session’s question → still what Setup does now', () => {
		const stream: StreamItem[] = [
			...both,
			{ id: 'a', at: 0, kind: 'user', text: 'Allowed', isApproval: true },
			{ id: 'b', at: 0, kind: 'user', text: 'which port?', from: 'signals/main' },
		];

		expect(jobOf(stream)?.isCurrent).toBe(true);
	});

	it('set up on another machine after one here → a job of its own', () => {
		const there =
			'crew server machines run vm1 -- add repo signals git@github.com:acme/signals.git';

		expect(jobOf([...both, ran(there)])).toEqual({ ...onMac, machine: 'vm1', repos: ['signals'] });
	});
});

describe('joinStream', () => {
	const add = ran('crew add repo store-front --path=/c');
	const second = ran('crew add repo store-api --path=/d');
	const made = ran('crew add workstream store-front/main store-front store-api');

	it('its first lines left the page → the same job, with all of its repos', () => {
		const kept = joinStream([add, second], [second, made]);

		expect(findSetupJob(kept)).toEqual({
			...onMac,
			id: add.id,
			repos: ['store-front', 'store-api'],
			ref: 'store-front/main',
		});
	});

	it('a repo removed after that → stays removed', () => {
		const removed = [second, ran('crew rm repo store-api'), answered()];

		expect(findSetupJob(joinStream([add, second], removed))?.repos).toEqual(['store-front']);
	});

	it('lines went by unseen → still the same job', () =>
		expect(findSetupJob(joinStream([add, second], [made]))?.repos).toEqual([
			'store-front',
			'store-api',
		]));

	it('a cleared conversation → nothing kept', () => expect(joinStream([add], [])).toEqual([]));
});

describe('settleJob', () => {
	const REF = 'store-front/main';
	const made = ran(`crew add workstream ${REF} store-front`);

	const settle = (command: string, refs: string[] | null, more: StreamItem[] = []) => {
		const job = findSetupJob([made, ran(command), answered(), ...more]);

		return job && settleJob(job, refs?.map((ref) => ({ ref })) ?? null);
	};

	it.each([
		`crew rm workstream ${REF} 2>&1 | tail -5`,
		`crew rm workstream ${REF}; crew ls workstreams`,
	])('%s → gone once crew no longer lists it', (command) => {
		expect(settle(command, null)?.ref).toBe(REF);
		expect(settle(command, [REF])?.ref).toBe(REF);
		expect(settle(command, ['signals/main'])).toBeNull();
	});

	it('a piped rename → followed under its new name', () =>
		expect(settle(`crew rename workstream ${REF} wrk1 | tail -2`, ['store-front/wrk1'])?.ref).toBe(
			'store-front/wrk1',
		));

	it('made again after it → no longer in doubt', () =>
		expect(settle(`crew rm workstream ${REF} | cat`, [], [made])?.ref).toBe(REF));

	it('nothing in doubt → never dropped for a missing row', () =>
		expect(settle('crew ls repos', [])?.ref).toBe(REF));
});
