// The "/" menu of a session's box and what Enter does with a command of Chat's. Claude's commands and
// skills are only filled in: the box sends them as words, as before.
import { forgetUpdateCheck } from './crew/update-check.js';
import { type KeyboardEvent, useEffect, useState } from 'react';
import { LOCAL_MACHINE } from '../shared/machine-ref.js';
import type { PageAction, SessionCommand } from '../shared/protocol.js';
import { applyMenuKey } from './box-menu-keys.js';
import { runCrew } from './crew/api.js';
import {
	describeUpdate,
	filterCommands,
	type MenuEntry,
	parseVoiceOsCommand,
	pickStart,
	planSlash,
	readTypedName,
	type SlashAction,
	type SlashLine,
} from './slash-commands.js';

export interface SlashCommands {
	entries: MenuEntry[];
	selected: number;
	line: SlashLine | null;
	dismissLine: () => void;
	// The box's keys while the menu is open; true when it took the key.
	handleKey: (event: KeyboardEvent) => boolean;
	// An entry picked: filled into the box, or run when it needs nothing more.
	choose: (entry: MenuEntry) => void;
	// Enter on the box: true when it was a command of Chat's (run here, not sent).
	runTyped: (text: string) => boolean;
	restart: () => void;
}

interface UseSlashCommandsParams {
	// The session's own commands, from Claude Code.
	commands: SessionCommand[];
	// The session the box talks to; null when none is on screen.
	sessionRef: string | null;
	text: string;
	setText: (text: string) => void;
	send: (message: PageAction) => void;
}

export const useSlashCommands = ({
	commands,
	sessionRef,
	text,
	setText,
	send,
}: UseSlashCommandsParams): SlashCommands => {
	const [selected, setSelected] = useState(0);
	const [line, setLine] = useState<SlashLine | null>(null);
	// Esc closes the menu until the text changes.
	const [closedFor, setClosedFor] = useState<string | null>(null);
	const typed = readTypedName(text);
	const entries =
		typed === null || closedFor === text
			? []
			: filterCommands(typed, sessionRef ? commands : [], Boolean(sessionRef));
	const index = Math.min(selected, Math.max(entries.length - 1, 0));

	// A new filter starts on the command named exactly, else its best match.
	const start = pickStart(entries, typed ?? '');

	useEffect(() => setSelected(start), [typed]);

	const run = (action: SlashAction): void => {
		const plan = planSlash(action, sessionRef);

		for (const planned of plan.actions) {
			send(planned);
		}

		setLine(plan.line);

		if (plan.crew === 'update') {
			void runCrew(LOCAL_MACHINE, { type: 'update' }).then((reply) => {
				forgetUpdateCheck();
				setLine(describeUpdate(reply.code, 'json' in reply ? reply.json : undefined, reply.stderr));
			});
		} else if (plan.crew === 'server_restart') {
			void runCrew(LOCAL_MACHINE, { type: 'server_restart' });
		}
	};

	const choose = (entry: MenuEntry): void => {
		setSelected(0);

		if (entry.source === 'voice-os' && entry.isImmediate) {
			const action = parseVoiceOsCommand(`/${entry.name}`, Boolean(sessionRef));

			setText('');

			if (action) {
				run(action);
			}

			return;
		}

		setText(`/${entry.name} `);
	};

	const handleKey = (event: KeyboardEvent): boolean => {
		const entry = entries[index];

		if (!entry) {
			return false;
		}

		return applyMenuKey(event, {
			index,
			length: entries.length,
			onMove: setSelected,
			onClose: () => setClosedFor(text),
			onChoose: () => choose(entry),
		});
	};

	const runTyped = (typedText: string): boolean => {
		const action = parseVoiceOsCommand(typedText, Boolean(sessionRef));

		if (!action) {
			return false;
		}

		run(action);

		return true;
	};

	return {
		entries,
		selected: index,
		line,
		dismissLine: () => setLine(null),
		handleKey,
		choose,
		runTyped,
		restart: () => run({ kind: 'restart' }),
	};
};
