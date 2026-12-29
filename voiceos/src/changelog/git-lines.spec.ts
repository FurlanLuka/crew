import { describe, expect, it } from 'bun:test';
import { readCommits, readPrTitle, readReleases } from './git-lines.js';

describe('readCommits', () => {
	it.each([
		[
			'git says what it made',
			'git commit -F m.txt',
			'[main 1a2b3c4] Alerts for asks\n 1 file',
			['Alerts for asks'],
		],
		[
			'quiet, its message quoted',
			'git add -A && git commit -qm "Say \\"hi\\" twice" && git push',
			'',
			['Say "hi" twice'],
		],
		[
			'a message over several lines → its first',
			"git commit -q -m 'Retry button\n\nMore about it' && ls",
			'',
			['Retry button'],
		],
		[
			'a heredoc',
			"git commit -qF - <<'E'\nRetry button\n\ngit commit -m no\nE\nls",
			'',
			['Retry button'],
		],
		[
			'a heredoc inside -m',
			'git commit -q -m "$(cat <<\'EOF\'\nRetry button\nEOF\n)"',
			'',
			['Retry button'],
		],
		[
			'settings ahead of it, in another folder',
			'GIT_AUTHOR_NAME="$A" git -C ../store-api commit -qam "Retry"',
			'',
			['Retry'],
		],
		['an amend that keeps its message', 'git commit -q --amend --no-edit', '', []],
		['nothing to commit', 'git commit -qm "Retry"', 'nothing to commit, working tree clean', []],
		[
			'git does not know who commits',
			'git commit -qm "Retry"; ls',
			'x\n*** Please tell me who you are.',
			[],
		],
		['only written about', 'grep -n "git commit -m x" notes.md; echo git commit -m y', '', []],
		['a script that mentions it', 'cat > a.sh <<\'E\'\ngit commit -m "no"\nE', '', []],
		['commit-tree', 'git commit-tree $T -m "snapshot"', '', []],
	])('%s', (_, command, output, subjects) => {
		expect(readCommits(command, output)).toEqual(subjects);
	});
});

describe('readReleases', () => {
	it.each([
		['a GitHub release', 'gh release create v8.4.0 --notes x', ['v8.4.0']],
		['a version tag pushed', 'git tag v8.4.0 && git push -q origin v8.4.0', ['v8.4.0']],
		['a branch pushed', 'git push -u origin release-notes', []],
		['a branch named after a version', 'git push origin fix/v8', []],
		['a tag taken away', 'git push --delete origin v8.4.0', []],
		['a push that only says what it would do', 'git push -n origin v8.4.0', []],
		['a tag only made', 'git tag v8.4.0', []],
		['an option after the name', 'git push origin v8.4.0 --dry-run', []],
		[
			'a release after a tag, in one go',
			'git push origin v8.4.0 && gh release create v8.4.0',
			['v8.4.0'],
		],
	])('%s', (_, command, versions) => {
		expect(readReleases(command, '')).toEqual(versions);
	});

	it.each([
		['a new tag', ' * [new tag]         v8.4.0 -> v8.4.0', ['v8.4.0']],
		['a branch with a version for a name', ' * [new branch]      v8.4.0 -> v8.4.0', []],
		['one refused', ' ! [rejected]        v8.4.0 -> v8.4.0 (already exists)', []],
	])('what git says it pushed: %s', (_, output, versions) => {
		expect(readReleases('git push origin v8.4.0', `To store-front.git\n${output}`)).toEqual(
			versions,
		);
	});
});

describe('readPrTitle', () => {
	it.each([
		['gh pr create --base main --title "Say \\"hi\\"" --body x', 'Say "hi"'],
		["git push && gh pr create -t 'Retry button' -F b.md", 'Retry button'],
		['gh pr create --fill', ''],
	])('%s', (command, title) => {
		expect(readPrTitle(command)).toBe(title);
	});
});
