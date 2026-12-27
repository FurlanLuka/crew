// What waits on the developer, a row each: on its own card and on Home.
import type { NeedRow } from './needs.js';
import { RowButton } from './RowButton.js';

interface NeedRowsProps {
	rows: NeedRow[];
	onOpen: (id: string) => void;
}

export const NeedRows = ({ rows, onOpen }: NeedRowsProps) =>
	rows.map((row) => (
		<RowButton
			key={row.id}
			dot="needs"
			title={row.title}
			sub={row.sub}
			isMono
			onPress={() => onOpen(row.id)}
		/>
	));
