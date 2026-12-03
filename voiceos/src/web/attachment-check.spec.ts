import { describe, expect, it } from 'bun:test';
import { MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, TOO_BIG_REASON } from '../shared/protocol.js';
import { checkAttachment } from './attachment-check.js';

describe('checkAttachment', () => {
	it('room and a size → it goes', () => {
		expect(checkAttachment({ file: { size: 10 }, room: 1 })).toBeNull();
	});

	it('no room left → the cap, before the size is even read', () => {
		expect(checkAttachment({ file: { size: MAX_ATTACHMENT_BYTES + 1 }, room: 0 })).toBe(
			`${MAX_ATTACHMENTS} files at most`,
		);
	});

	it('too big, or empty → why not', () => {
		expect(checkAttachment({ file: { size: MAX_ATTACHMENT_BYTES + 1 }, room: 3 })).toBe(
			TOO_BIG_REASON,
		);
		expect(checkAttachment({ file: { size: MAX_ATTACHMENT_BYTES }, room: 3 })).toBeNull();
		expect(checkAttachment({ file: { size: 0 }, room: 3 })).toBe('empty file');
	});
});
