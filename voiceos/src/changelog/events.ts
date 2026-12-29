// What crew's changelog is told of a session, in the order it happened: the shapes `crew changelog
// _record` reads (crew/internal/changelog/record.go).
import type { WorkMark } from '../shared/work-marks.js';

export type ItemKind =
	'chose' | 'said' | 'note' | 'commit' | 'pr' | 'merged' | 'released' | 'agent' | 'agent_done';

/** Something a session did or said, before the recorder adds when and in which conversation. */
export type SessionEvent =
	| ({ type: 'mark' } & WorkMark)
	| { type: 'item'; id: string; kind: ItemKind; text: string; message: string }
	// The developer's messages the turn read; absent when Claude Code did not say.
	| { type: 'turn_ended'; answered?: string[] }
	| { type: 'cleared' };

export type ChangelogEvent = { at: string } & (
	| (SessionEvent & { conversation?: string })
	| { type: 'you'; id: string; text: string; message: string; conversation?: string }
	// The main session goes on with a task's finished work
	| { type: 'handed'; task: number }
	| { type: 'stopped' }
);
