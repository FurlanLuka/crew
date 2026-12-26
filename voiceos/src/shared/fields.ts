// Field shapes both doors check the same way: the page's WebSocket (gateway/validate.ts) and the
// chat API (api/schema.ts). Browser-safe (zod only).
import { z } from 'zod';
import { MAX_TEXT_CHARS } from './protocol.js';
import { TASK_LIMITS } from './tasks.js';

// The page's field allows as much; the reducer holds the same line.
export const MAX_NAME_LENGTH = 60;
export const MAX_ANSWER_CHARS = 2000;
export const MAX_PLAN_MESSAGE_CHARS = 4000;

export const isOneLine = (value: string): boolean => !/[\0\n\r]/.test(value);

export const refSchema = z.string().min(1).max(200);

export const textSchema = z.string().min(1).max(MAX_TEXT_CHARS);

// A title or a tool's name is one line crew takes as an argument: never a flag.
export const taskTitleSchema = z
	.string()
	.trim()
	.min(1)
	.max(TASK_LIMITS.title)
	.refine((value) => isOneLine(value) && !value.startsWith('-'), 'one line, not a flag');

export const toolNameSchema = taskTitleSchema.refine(
	(value) => value.length <= TASK_LIMITS.toolName,
	`at most ${TASK_LIMITS.toolName} characters`,
);

export const taskBodySchema = z.string().min(1).max(TASK_LIMITS.body);

export const toolIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

// An empty name clears it.
export const sessionNameSchema = z.string().max(MAX_NAME_LENGTH).refine(isOneLine, 'one line');

// A dev server's name, as crew takes it positionally: never a flag, never a second line.
export const serverNameSchema = z
	.string()
	.min(1)
	.max(200)
	.refine((value) => isOneLine(value) && !value.startsWith('-'), 'a server name');

export const serverNamesSchema = z.array(serverNameSchema).min(1).max(20);
