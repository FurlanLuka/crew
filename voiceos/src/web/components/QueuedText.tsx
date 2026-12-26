import type { QueuedMessage } from '../../shared/protocol.js';
import { describeCarried } from '../../state/attachments.js';

// One queued message as a line: where the server's own information is from, its words, the files it
// carries. Rendered inside one flex item, so the label reads as part of the line.
export const QueuedText = ({ item }: { item: QueuedMessage }) => (
	<>
		{item.info && <span className="c-amber">from {item.info} · </span>}
		{item.text}
		{item.attachments?.length ? (
			<span className="c-dim"> ·{describeCarried(item.attachments)}</span>
		) : null}
	</>
);
