import { describe, expect, it } from 'bun:test';
import { isRepoSetUp, listRepoFacts } from './repo-facts.js';
import type { CrewProject } from './types.js';

const repo = (patch: Partial<CrewProject> = {}): CrewProject => ({
	name: 'store-front',
	path: '/Users/dev/code/store-front',
	remote: '',
	...patch,
});

const factOf = (project: CrewProject, key: string, workstreams: string[] = []) =>
	listRepoFacts(project, workstreams).find((fact) => fact.key === key)?.value;

describe('what crew recorded about a repo', () => {
	it('added and nothing more → every gap said, quietly', () => {
		const facts = listRepoFacts(repo(), []);

		expect(facts.filter((fact) => fact.isDim).map((fact) => fact.key)).toEqual([
			'install',
			'servers',
			'environment',
			'workstreams',
		]);
		expect(isRepoSetUp(repo())).toBe(false);
	});

	it('a git remote → where it is from; none → its folder', () => {
		const remote = 'git@github.com:acme/store-front.git';

		expect(factOf(repo({ remote }), 'source')).toBe(remote);
		expect(factOf(repo(), 'source')).toBe('/Users/dev/code/store-front');
	});

	it('a server that listens, one that does not, and one in a folder', () => {
		const project = repo({
			dev_servers: [
				{ name: 'web', command: 'bun run dev', port: 3000, dir: 'apps/web' },
				{ name: 'worker', command: 'bun run jobs', port: 0 },
			],
		});

		expect(factOf(project, 'server web')).toBe('web: bun run dev · :3000 · in apps/web');
		expect(factOf(project, 'server worker')).toBe('worker: bun run jobs · no port');
		expect(isRepoSetUp(project)).toBe(true);
	});

	it('a binding → its name and source, never a value that may be a secret', () => {
		const project = repo({
			bindings: [
				{ var: 'API_URL', value: '{{store-api/web}}', server: 'web' },
				{ var: 'API_TOKEN', value: 'sk-live-secret' },
			],
		});

		expect(factOf(project, 'binding API_URL web')).toEndWith('· web only');
		expect(JSON.stringify(listRepoFacts(project, []))).not.toContain('sk-live-secret');
	});

	it('several under one label → the label said once', () => {
		const project = repo({
			dev_servers: [
				{ name: 'web', command: 'bun run dev', port: 3000 },
				{ name: 'worker', command: 'bun run jobs', port: 0 },
			],
			bindings: [
				{ var: 'API_URL', value: '{{store-api}}' },
				{ var: 'SIGNALS_URL', value: '{{signals}}' },
			],
		});
		const labels = listRepoFacts(project, []).map((fact) => fact.label);

		expect(labels).toEqual(['From', 'Install', 'Server', '', 'Environment', '', 'Used in']);
	});

	it('the workstreams that hold it, by name', () => {
		expect(factOf(repo(), 'workstreams', ['store-front/main', 'store-front/v2'])).toBe(
			'store-front/main, store-front/v2',
		);
	});
});
