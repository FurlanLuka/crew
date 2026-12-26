import { describe, expect, it } from 'bun:test';
import type { HookCallback } from '@anthropic-ai/claude-agent-sdk';
import { canAskFromHook, createCrewGuard, needsDeveloper } from './crew-guard.js';

describe('needsDeveloper', () => {
	const asking = [
		'crew rm workstream store-front/main',
		'crew rm repo store-front/main signals',
		'crew rm store-front',
		'crew --json rm store-front',
		'crew rm binding store-front API_URL',
		'crew rm override store-front/main API_URL',
		// Neither takes a dry run: they would remove.
		'crew rm binding store-front API_URL --dry-run',
		'crew rm project signals --dry-run',
		'crew uninstall --dry-run',
		'crew clean',
		'crew trash empty',
		'crew uninstall --yes',
		'crew restore',
		'crew _restore 2026 --version=8.0.0',
		'crew update',
		'crew migrate --yes',
		'crew kill',
		'crew import setup.json --all --replace',
		'crew chat rm abc',
		'crew dev rm store-front web',
		'crew tool rm lint',
		'crew task close store-front/main#3',
		'crew server stop',
		'crew server restart',
		'crew voice restart',
		'crew server remote stop',
		'crew server dev push',
		'crew server machines rm vm1',
		'crew server phones add --name=iPad',
		'crew server phones rm p1',
		'crew server tailscale off',
		'crew server discord off',
		'crew server machines run vm1 -- rm workstream store-front/main',
		'crew server machines run vm1 -- server stop',
		// The server's commands take no dry run either.
		'crew server stop --dry-run',
		'crew server restart --dry-run',
		'crew server remote stop --dry-run',
		'crew server machines rm vm1 --dry-run',
		'crew server tailscale serve --dry-run',
		'crew server discord off --dry-run',
		'crew server machines run vm1 -- server stop --dry-run',
	];

	for (const command of asking) {
		it(`${command} → asks`, () => {
			expect(needsDeveloper(command)).toBe(true);
		});
	}

	const wrapped = [
		'/root/.local/bin/crew rm store-front',
		'cd /tmp && crew rm store-front',
		'crew ls repos; crew clean',
		'crew \\\n  rm store-front',
		'crew "rm" store-front',
		"ssh vm1 'crew rm store-front'",
		'bash -c "crew rm store-front"',
		'echo $(crew rm store-front)',
		'crew ls workstreams | xargs crew rm workstream',
		'FOO=1 nohup crew clean &',
		// The flag is only a comment.
		'crew rm store-front # --dry-run',
		'crew rm store-front --dry-run && crew rm store-front',
		// An expansion among its words does not cut the command in two.
		'for id in vm1 vm2; do crew server machines run ${id} -- rm workstream store-front/main; done',
		'crew import ${FILE} --replace --all',
		'crew import "$(pwd)/setup.json" --replace',
		'crew import `ls *.json` --replace',
		'crew add repo signals $(echo $(crew rm store-front))',
		'$(which crew) rm store-front',
		// Nor does a redirect, or a character a quote keeps from the shell.
		'crew 2>/dev/null rm workstream store-front/main',
		'crew 2>"/tmp/my log" rm workstream store-front/main',
		'ssh vm1 "crew 2>/dev/null rm store-front"',
		'crew import setup.json 2>/dev/null --replace',
		'crew import - < setup.json --all --replace',
		'crew import "setup (1).json" --all --replace',
		'crew import setup\\ \\(1\\).json --replace',
		`ssh vm1 "crew import 'setup (1).json' --replace"`,
		'crew ls workstreams | xargs -I{} crew server machines run {} -- rm workstream store-front/main',
		'crew import <(ssh vm1 crew export --all) --all --replace',
		'echo "$(crew import \\"setup (1).json\\" --replace)"',
		'for i in 1 2; do crew server machines run vm$((i+1)) -- rm workstream store-front/main; done',
		'bash <<< "crew rm store-front"',
		'diff <(crew rm store-front) /dev/null',
	];

	for (const command of wrapped) {
		it(`${JSON.stringify(command)} → asks`, () => {
			expect(needsDeveloper(command)).toBe(true);
		});
	}

	const passing = [
		'',
		'crew',
		'crew ls repos --json',
		'crew add repo signals https://example.com/signals.git',
		'crew add workstream store-front/main store-front',
		'crew rm workstream store-front/main --dry-run',
		'crew rm workstream ${ref} --dry-run',
		'crew rm workstream "$(cat ref)" --dry-run',
		'crew kill -n',
		'crew clean --dry-run',
		'crew restore --dry-run',
		'crew migrate --dry-run',
		'crew update --check',
		'crew trash',
		'crew import setup.json --plan',
		'crew help rm',
		'crew dev stop store-front/main',
		'crew dev restart store-front/main',
		'crew check repo signals',
		'crew setup store-front/main signals',
		'crew server status',
		'crew server logs --since=10m',
		'crew server phones ls',
		'crew server machines add vm1',
		'crew server machines run vm1 -- ls workstreams',
		'crew server machines run vm1 -- rm store-front --dry-run',
		'crew server dev push --dry-run',
		'git rm README.md',
		'crew server machines run --help',
		'diff <(crew ls repos) <(crew ls workstreams)',
		'crew ls repos --json 2>/dev/null | jq "map(.name)"',
		'crew import "setup (1).json" --plan',
		'crew ls machines | xargs -I{} crew server machines run {} -- ls workstreams',
		'crew kill --dry-run > "/tmp/what it would do"',
		'ls ~/.crew/trash',
	];

	for (const command of passing) {
		it(`${command || '(nothing)'} → runs`, () => {
			expect(needsDeveloper(command)).toBe(false);
		});
	}
});

describe('canAskFromHook', () => {
	it('2.1.211 and newer → yes; older or unknown → no', () => {
		const versions = ['2.1.211', '2.1.358 (Claude Code)', '2.2.0', '3.0.0', '2.1.210', '1.9.999'];

		expect(versions.map(canAskFromHook)).toEqual([true, true, true, true, false, false]);
		expect(['', null].map(canAskFromHook)).toEqual([false, false]);
	});
});

describe('createCrewGuard', () => {
	// As Claude Code picks a hook: its matcher against the whole tool name.
	const run = async (command: string, version: string | null, tool = 'Bash') => {
		const guard = createCrewGuard({ ref: 'setup', readClaudeVersion: () => version });
		const hook = guard.PreToolUse?.find(({ matcher }) => new RegExp(`^(?:${matcher})$`).test(tool))
			?.hooks[0] as HookCallback | undefined;

		if (!hook) {
			return 'no hook';
		}

		const output = (await hook(
			{ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { command } } as never,
			undefined,
			{ signal: new AbortController().signal },
		)) as { hookSpecificOutput?: { permissionDecision?: string } };

		return output.hookSpecificOutput?.permissionDecision;
	};

	it('a destructive command → asks the developer', async () => {
		expect(await run('crew clean', '2.1.358')).toBe('ask');
		expect(await run('crew clean', '2.1.358', 'Monitor')).toBe('ask');
		expect(await run('crew clean', '2.1.358', 'Read')).toBe('no hook');
	});

	it('a Claude Code whose Auto mode could answer for them → denied', async () => {
		expect(await run('crew clean', '2.1.200')).toBe('deny');
		expect(await run('crew clean', null)).toBe('deny');
	});

	it('anything else → no say', async () => {
		expect(await run('crew ls repos', null)).toBeUndefined();
	});
});
