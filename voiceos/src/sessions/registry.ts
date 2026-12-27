import { readFileSync } from 'node:fs';
import { writeJsonAtomic } from '../memory/json-file.js';
import { createLogger } from '../log.js';
import { baseRef } from '../shared/machine-ref.js';

const log = createLogger('registry');

export interface SessionRecord {
	sessionId: string;
	updatedAt: string;
	// The server context version this session has seen (voice-context.ts).
	briefing?: string;
	// The SDK's running cost total at its last turn (a task's): a resumed conversation's totals go on
	// from it, so its next run counts only what it spends itself.
	costTotal?: number;
}

export type Registry = Record<string, SessionRecord>;

const readRegistryText = (file: string): string | null => {
	try {
		return readFileSync(file, 'utf8');
	} catch {
		// A missing registry is a fresh start.
		return null;
	}
};

export const loadRegistry = (file: string): Registry => {
	const text = readRegistryText(file);

	if (text === null) {
		return {};
	}

	try {
		const parsed = JSON.parse(text) as unknown;

		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			throw new Error('not an object');
		}

		const registry: Registry = {};

		for (const [ref, value] of Object.entries(parsed as Record<string, unknown>)) {
			const record = value as Partial<SessionRecord>;

			if (typeof record?.sessionId === 'string') {
				registry[ref] = {
					sessionId: record.sessionId,
					updatedAt: String(record.updatedAt ?? ''),
					...(typeof record.briefing === 'string' ? { briefing: record.briefing } : {}),
					...(typeof record.costTotal === 'number' ? { costTotal: record.costTotal } : {}),
				};
			}
		}

		return registry;
	} catch (error) {
		log.warn('registry unreadable, starting empty', { file, error: String(error) });

		return {};
	}
};

export const saveRegistry = (file: string, registry: Registry): void => {
	writeJsonAtomic(file, registry);
};

export interface RecordSessionParams {
	file: string;
	ref: string;
	sessionId: string;
	briefing?: string;
	now?: Date;
}

export const recordSession = ({
	file,
	ref,
	sessionId,
	briefing,
	now = new Date(),
}: RecordSessionParams): Registry => {
	const registry = loadRegistry(file);
	const previous = registry[ref];
	// A resumed session (same id) keeps the briefing it had: its prompt did not change. Its cost
	// total too: a new conversation starts from nothing.
	const isSame = previous?.sessionId === sessionId;
	const seenBriefing = isSame ? previous.briefing : briefing;

	registry[ref] = {
		sessionId,
		updatedAt: now.toISOString(),
		...(seenBriefing ? { briefing: seenBriefing } : {}),
		...(isSame && previous.costTotal !== undefined ? { costTotal: previous.costTotal } : {}),
	};
	saveRegistry(file, registry);

	return registry;
};

export const markBriefed = (file: string, ref: string, briefing: string): Registry => {
	const registry = loadRegistry(file);
	const record = registry[ref];

	if (record) {
		registry[ref] = { ...record, briefing };
	}

	saveRegistry(file, registry);

	return registry;
};

export const recordCostTotal = (file: string, ref: string, costTotal: number): Registry => {
	const registry = loadRegistry(file);
	const record = registry[ref];

	if (record) {
		registry[ref] = { ...record, costTotal };
		saveRegistry(file, registry);
	}

	return registry;
};

export const forgetSession = (file: string, ref: string): Registry => {
	const registry = loadRegistry(file);

	delete registry[ref];
	saveRegistry(file, registry);

	return registry;
};

export interface RenameSessionParams {
	file: string;
	from: string;
	to: string;
}

export const renameSession = ({ file, from, to }: RenameSessionParams): Registry => {
	// A renamed ref keeps its conversation; a record already under the new name wins.
	const registry = loadRegistry(file);
	const record = registry[from];

	if (!record || registry[to]) {
		return registry;
	}

	registry[to] = record;
	delete registry[from];
	saveRegistry(file, registry);

	return registry;
};

interface MoveWorkstreamParams {
	file: string;
	from: string;
	to: string;
}

// A renamed workstream's conversations, its tasks' too, go on under its new name. What is still kept there is
// of one that had the name before, or was begun before the rename was noticed: it gives way.
export const moveWorkstream = ({ file, from, to }: MoveWorkstreamParams): void => {
	const entries = Object.entries(loadRegistry(file));
	const isOf =
		(base: string) =>
		([ref]: [string, SessionRecord]) =>
			baseRef(ref) === base;
	const moved = entries.filter(isOf(from));

	if (moved.length === 0) {
		return;
	}

	saveRegistry(
		file,
		Object.fromEntries([
			...entries.filter((entry) => !isOf(from)(entry) && !isOf(to)(entry)),
			...moved.map(([ref, record]) => [`${to}${ref.slice(from.length)}`, record]),
		]),
	);
};

export const listRecordsOf = (file: string, base: string): Registry =>
	Object.fromEntries(Object.entries(loadRegistry(file)).filter(([ref]) => baseRef(ref) === base));
