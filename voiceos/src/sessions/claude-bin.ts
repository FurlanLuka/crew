import { join } from 'node:path';

export interface ResolveClaudeBinParams {
	override: string | undefined;
	compiled: boolean;
	which: (command: string) => string | null;
}

export const resolveClaudeBin = ({
	override,
	compiled,
	which,
}: ResolveClaudeBinParams): string | null | undefined => {
	if (override) {
		return override;
	}

	// From source the SDK's pinned claude runs (undefined lets the SDK decide).
	if (!compiled) {
		return undefined;
	}

	// A compiled build can't reach the SDK's bundled claude in node_modules; null means none found.
	return which('claude');
};

// Looked up again on each call: Claude Code installed while crew runs is used from the next start.
// Its installer puts it in ~/.local/bin, which the server's own PATH may not have.
export const findClaude = (home: string): string | null | undefined =>
	resolveClaudeBin({
		// What crew found at the server's start: gone since (moved by its installer), it is looked up.
		override: Bun.which(process.env.VOICEOS_CLAUDE_BIN ?? '') ?? undefined,
		compiled: isCompiled(),
		which: (command) => lookUp({ command, path: process.env.PATH ?? '', home }),
	});

interface LookUpParams {
	command: string;
	path: string;
	home: string;
}

export const lookUp = ({ command, path, home }: LookUpParams): string | null =>
	Bun.which(command, { PATH: path }) ?? Bun.which(command, { PATH: join(home, '.local', 'bin') });

// For a log line: null is none found, undefined the SDK's own.
export const describeClaude = (bin: string | null | undefined): string =>
	bin === null ? 'none' : (bin ?? 'sdk-bundled');

export const isCompiled = (main: string = Bun.main): boolean => {
	return main.startsWith('/$bunfs/') || main.includes('~BUN');
};
