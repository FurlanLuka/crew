import { describe, expect, it } from 'bun:test';
import type { StreamItem } from '../../shared/protocol.js';
import { findSetupJob } from './setup-job.js';

let next = 0;
const ran = (command: string): StreamItem => ({
	id: `t${next++}`,
	at: 0,
	kind: 'tool',
	name: 'Bash',
	summary: `run ${command}`,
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

	it('something said since → no longer what Crew does now', () => {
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
		];

		expect(jobOf(stream)).toBeNull();
	});

	it('a removal only previewed, or of something else → it stays', () => {
		const stream = [
			ran('crew add repo store-front --path=/c'),
			ran('crew rm repo store-front --dry-run'),
			ran('crew rm repo signals'),
		];

		expect(jobOf(stream)).toEqual({ ...onMac, repos: ['store-front'] });
	});

	it('added again after its removal → a job of its own', () => {
		const again = ran('crew add repo store-front --path=/c');
		const stream = [
			ran('crew add repo store-front --path=/c'),
			ran('crew rm repo store-front'),
			said('add it again'),
			again,
		];

		expect(findSetupJob(stream)?.id).toBe(again.id);
	});
});
