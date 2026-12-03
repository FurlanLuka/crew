// Whether a file may go with the next words, pure: the cap on files waiting, the size limit, and
// nothing empty. room: how many more the session takes now.
import { MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, TOO_BIG_REASON } from '../shared/protocol.js';

interface CheckAttachmentParams {
	file: { size: number };
	room: number;
}

// null: it goes; otherwise why not, said on its chip.
export const checkAttachment = ({ file, room }: CheckAttachmentParams): string | null => {
	if (room <= 0) {
		return `${MAX_ATTACHMENTS} files at most`;
	}

	if (file.size > MAX_ATTACHMENT_BYTES) {
		return TOO_BIG_REASON;
	}

	return file.size === 0 ? 'empty file' : null;
};
