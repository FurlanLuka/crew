// What a finished shell command put into git's history, read off its text. Pull requests are not read
// here: Claude Code says itself what a command did to one (its result's gitOperation).

const COMMIT_PATTERN =
	/(?:^|[;&|(]|\bthen\b|\bdo\b)\s*(?:[A-Z_]+=(?:"[^"]*"|'[^']*'|\S*)\s+)*git(?:\s+-[Cc]\s+\S+)*\s+commit(?=\s)(.*)$/;
const RELEASE_PATTERN = /(?:^|[;&|(])\s*gh\s+release\s+create\s+["']?(v?\d[\w.+-]*)/;
const TAG_PUSH_PATTERN =
	/(?:^|[;&|(])\s*git(?:\s+-[Cc]\s+\S+)*\s+push\b[^;&|]*?\s["']?(?:refs\/tags\/)?(v\d+\.\d+[\w.+-]*)["']?(?=\s|[;&|)]|$)/;
// A push that takes a tag away, or only says what it would do
const UNPUBLISHED_PATTERN = /\s(?:--delete|-d|--dry-run|-n)(?=\s|$)/;
const HEREDOC_PATTERN = /<<-?\s*\\?(["']?)(\w+)\1/;
const MESSAGE_PATTERN = /\s(?:-\w*m|--message)[\s=]*(?:"((?:[^"\\]|\\.)*)|'([^']*)|(\S+))/;
// git's own line for a commit that was made: [branch 1a2b3c4] The subject
const COMMITTED_PATTERN = /^\[[^\]\n]+ [0-9a-f]{7,40}\] (.+)$/gm;
const NOT_COMMITTED_PATTERN =
	/^(?:fatal: |error: |nothing to commit|nothing added to commit|no changes added to commit|\*\*\* Please tell me who you are)/m;

interface ScriptLine {
	text: string;
	// The first line of the heredoc it opens
	heredoc: string;
}

// A heredoc's lines are what a command is fed, never commands: a script written that way may well
// mention git commit.
const readScriptLines = (command: string): ScriptLine[] => {
	const lines: ScriptLine[] = [];
	let ends = '';

	for (const text of command.replaceAll('\\\n', ' ').split('\n')) {
		const last = lines.at(-1);

		if (ends) {
			if (text.trim() === ends) {
				ends = '';
			} else if (last && !last.heredoc) {
				last.heredoc = text.trim();
			}

			continue;
		}

		ends = HEREDOC_PATTERN.exec(text)?.[2] ?? '';
		lines.push({ text, heredoc: '' });
	}

	return lines;
};

const readSubject = ({ text, heredoc }: ScriptLine): string | null => {
	const options = COMMIT_PATTERN.exec(text)?.[1];

	if (options === undefined) {
		return null;
	}

	const [, double, single, bare] = MESSAGE_PATTERN.exec(options) ?? [];
	const said = double?.replace(/\\(["\\$`])/g, '$1') ?? single ?? bare ?? '';

	// -m "$(cat <<'EOF' and -F - <<'EOF': the message is the heredoc
	return heredoc && (!said || said.startsWith('$(')) ? heredoc : said.trim() || null;
};

/** The subjects of the commits a command made, none when git said it made none. */
export const readCommits = (command: string, output: string): string[] => {
	if (!command.includes('commit')) {
		return [];
	}

	const committed = [...output.matchAll(COMMITTED_PATTERN)].map((match) => match[1] as string);

	if (committed.length > 0) {
		return committed;
	}

	// A quiet commit prints nothing: its own message is all there is to go by
	return NOT_COMMITTED_PATTERN.test(output)
		? []
		: readScriptLines(command).flatMap((line) => readSubject(line) ?? []);
};

const readPushedTag = (line: string): string | null => {
	const match = TAG_PUSH_PATTERN.exec(line);
	const [push = '', tag] = match ?? [];

	if (!match || !tag) {
		return null;
	}

	// An option may stand after the name too
	const [rest = ''] = line.slice(match.index + push.length).split(/[;&|)]/);

	return UNPUBLISHED_PATTERN.test(push + rest) ? null : tag;
};

// git's own line for what it pushed: " * [new tag]  v8.4.0 -> v8.4.0". A branch can have a version's name.
const isPushedAsOther = (name: string, output: string): boolean => {
	const line = output.split('\n').find((each) => each.includes(` ${name} -> ${name}`));

	return line !== undefined && !line.includes('[new tag]');
};

/** The versions a command published: a GitHub release, or a version tag pushed. */
export const readReleases = (command: string, output: string): string[] => {
	const versions = readScriptLines(command).flatMap(({ text }) => {
		const released = RELEASE_PATTERN.exec(text)?.[1];
		const pushed = readPushedTag(text);

		return [
			...(released ? [released] : []),
			...(pushed && !isPushedAsOther(pushed, output) ? [pushed] : []),
		];
	});

	return [...new Set(versions)];
};

/** The title a `gh pr create` was given. */
export const readPrTitle = (command: string): string => {
	const [, double, single] =
		/gh\s+pr\s+create\b[\s\S]*?\s(?:--title|-t)[\s=]+(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/.exec(
			command,
		) ?? [];

	return double?.replace(/\\(["\\$`])/g, '$1') ?? single ?? '';
};
