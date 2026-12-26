import { describe, expect, it } from 'bun:test';
import { readGolden } from '../../../test/support/fake-crew.js';
import type { CrewBackup, CrewRestorePlan } from './types.js';
import {
	type UpdateCheck,
	describeBackup,
	describeRestorePlan,
	countLeftovers,
	describeLeftovers,
	describeTrust,
	describeUpdate,
	CONFIG_FIELDS,
	isPortChanged,
	planConfigSave,
	showConfigValue,
} from './settings.js';

describe('describeUpdate', () => {
	const lines =
		readGolden<Record<'update_offline' | 'update_dev' | 'update_current', string>>(
			'crew-lines.json',
		);

	it('crew update --check --json goldens → a release to install, or the line crew prints', () => {
		expect(describeUpdate(readGolden<UpdateCheck>('update-check.json'), null)).toEqual({
			kind: 'available',
			current: '4.1.0',
			latest: '4.2.0',
		});
		expect(describeUpdate(readGolden<UpdateCheck>('update-check-offline.json'), null)).toEqual({
			kind: 'line',
			text: lines.update_offline,
		});
		expect(describeUpdate(readGolden<UpdateCheck>('update-check-dev.json'), null)).toEqual({
			kind: 'line',
			text: lines.update_dev,
		});
		expect(describeUpdate(readGolden<UpdateCheck>('update-check-current.json'), null)).toEqual({
			kind: 'line',
			text: lines.update_current,
		});
	});

	it('a dev build → never a release to install, even one crew called available', () => {
		expect(
			describeUpdate(
				{
					current: 'dev-abc123',
					latest: '7.0.6',
					available: true,
					dev: true,
					line: 'crew (dev build abc123) — l',
				},
				null,
			),
		).toEqual({ kind: 'line', text: 'crew (dev build abc123) — l' });
	});

	it("anything but a release to install → crew's own line, word for word", () => {
		expect(
			describeUpdate(
				{
					current: 'dev',
					latest: '4.2.0',
					available: false,
					line: 'crew (dev build) — x',
				},
				null,
			),
		).toEqual({ kind: 'line', text: 'crew (dev build) — x' });
		expect(
			describeUpdate(
				{
					current: '4.1.0',
					available: true,
					latest: '4.2.0',
					error: 'offline',
					line: 'l',
				},
				null,
			),
		).toEqual({ kind: 'line', text: 'l' });
	});

	it("installed, crew's server still on the one before → restart it; the same one, or either built from source → nothing to do", () => {
		const check = { current: '8.2.0', latest: '8.2.0', available: false, line: 'l' };

		expect(describeUpdate(check, '8.1.0')).toEqual({ kind: 'restart', installed: '8.2.0' });
		expect(describeUpdate(check, '8.2.0')).toEqual({ kind: 'line', text: 'l' });
		expect(describeUpdate(check, 'dev')).toEqual({ kind: 'line', text: 'l' });
		expect(describeUpdate({ ...check, current: 'dev', dev: true }, '8.2.0')).toEqual({
			kind: 'line',
			text: 'l',
		});
	});

	it('nothing read yet → nothing shown', () => {
		expect(describeUpdate({}, null)).toBeNull();
	});

	it('asked before the server came back as the release it names → nothing, until it is asked again', () => {
		expect(
			describeUpdate({ current: '8.1.0', latest: '8.2.0', available: true }, '8.2.0'),
		).toBeNull();
	});
});

describe('planConfigSave', () => {
	const CONFIG = readGolden<Record<string, unknown>>('config-show.json');

	it('only the fields edited away from what crew has', () => {
		const domain = String(CONFIG.domain ?? '');

		expect(planConfigSave(CONFIG, { domain, server_ip: '10.0.0.9' })).toEqual([
			{ type: 'config_set', key: 'server_ip', value: '10.0.0.9' },
		]);
		expect(planConfigSave(CONFIG, {})).toEqual([]);
	});

	it('a port at its default reads empty; emptied, it saves 0 (the default), and untouched saves nothing', () => {
		const config = { proxy_port: 0, proxy_https_port: 8443 };

		expect(planConfigSave(config, { proxy_port: '' })).toEqual([]);
		expect(planConfigSave(config, { proxy_https_port: '' })).toEqual([
			{ type: 'config_set', key: 'proxy_https_port', value: '0' },
		]);
		expect(planConfigSave(config, { proxy_https_port: '-1' })).toEqual([
			{ type: 'config_set', key: 'proxy_https_port', value: '-1' },
		]);
	});
});

describe('showConfigValue', () => {
	const field = (key: string) => CONFIG_FIELDS.find((candidate) => candidate.key === key)!;

	it.each([
		['proxy_port', { proxy_port: 0 }, ''],
		['proxy_port', { proxy_port: 8080 }, '8080'],
		['proxy_https_port', { proxy_https_port: 0 }, ''],
		['proxy_https_port', {}, ''],
		['proxy_https_port', { proxy_https_port: -1 }, '-1'],
		['domain', { domain: 'dev.example.com' }, 'dev.example.com'],
	] as const)('%s %j → %j', (key, config, want) => {
		expect(showConfigValue(field(key), config)).toBe(want);
	});
});

describe('countLeftovers', () => {
	it('prune rows → not counted: crew lists one per repo whether or not git has anything to prune', () => {
		expect(
			countLeftovers([
				{ kind: 'prune', path: '/r/a' },
				{ kind: 'prune', path: '/r/b' },
			]),
		).toBe(0);
		expect(
			countLeftovers([
				{ kind: 'prune', path: '/r/a' },
				{ kind: 'check', path: '/c/x' },
				{ kind: 'logs', path: '/l/y' },
			]),
		).toBe(2);
		expect(countLeftovers(readGolden('clean-dry-run.json'))).toBe(3);
		expect(countLeftovers(null)).toBe(0);
	});
});

describe('describeLeftovers', () => {
	it('crew clean --dry-run --json → what each thing is and where', () => {
		expect(describeLeftovers(readGolden('clean-dry-run.json'))).toEqual([
			'an old check: /Users/dev/.crew/checks/store-api.json',
			'logs of a removed workstream: /Users/dev/.crew/logs/old-ws--main',
			'the trash: /Users/dev/.crew/trash',
		]);
	});

	it('prune rows → left out, the same rule as the count', () => {
		expect(
			describeLeftovers([
				{ kind: 'prune', path: '/r/a' },
				{ kind: 'check', path: '/c/x.json' },
			]),
		).toEqual(['an old check: /c/x.json']);
	});
});

describe('describeTrust', () => {
	it("the CA's address for the other device, with its fingerprint", () => {
		expect(
			describeTrust({ pem_url: 'http://192.168.1.20/crew-ca.pem', fingerprint: 'AB:CD' }),
		).toBe(
			"On the other device, open http://192.168.1.20/crew-ca.pem and trust crew's certificate (fingerprint AB:CD).",
		);
		expect(describeTrust({})).toBeNull();
	});
});

describe('backups and a restore (crew ls backups / restore --dry-run goldens)', () => {
	const read = readGolden;

	it('a backup: its day, which crew took it, how much it holds', () =>
		expect(read<CrewBackup[]>('ls-backups.json').map(describeBackup)).toEqual([
			'Oct 2 · crew 8.0.0 · 3 files · 51 KB',
			'Oct 2 · crew 7.0.6 · 2 files · 48 KB',
		]));

	it('the plan, one line per thing it does; nothing said for a part it does not touch', () => {
		const plan = read<CrewRestorePlan>('restore-dry-run.json');

		expect(describeRestorePlan(plan)).toEqual([
			'crew and its server go back to 7.0.6',
			'2 records put back, 2 records made since removed',
			'workstreams made since, removed: store-front/latency',
			'1 checkout made since, to the trash: store-front/latency store-api',
			'1 task scratch copy to the trash',
			'task branches kept, to delete by hand if unwanted: store-api: task/a1b2c3',
			'each other machine restores its own newest 7.0.6 backup: vm1',
		]);
		expect(
			describeRestorePlan({
				...plan,
				binaries: [],
				files: { write: plan.files.write, delete: [] },
				workstreams: [],
				checkouts: [],
				scratch_copies: 0,
				task_branches: [],
				remotes: [],
			}),
		).toEqual([
			'crew and its server go back to 7.0.6 (downloaded: this backup kept no binaries)',
			'2 records put back',
		]);
	});
});

describe('the ports in Addresses and proxy', () => {
	const config = { server_ip: '', ssh_host: '', proxy_port: 0, proxy_https_port: 0, domain: '' };

	it('unset, or set to what crew uses anyway → folded; any other → shown', () => {
		expect(isPortChanged(null)).toBe(false);
		expect(isPortChanged(config)).toBe(false);
		expect(isPortChanged({ ...config, proxy_port: 80, proxy_https_port: 443 })).toBe(false);
		expect(isPortChanged({ ...config, server_ip: '10.0.0.9' })).toBe(false);
		expect(isPortChanged({ ...config, proxy_port: 8080 })).toBe(true);
		expect(isPortChanged({ ...config, proxy_https_port: -1 })).toBe(true);
	});
});
