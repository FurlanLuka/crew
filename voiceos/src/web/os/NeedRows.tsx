// What waits on the developer, a row each: on its own card and on Home.
import type { NeedRow } from './needs.js';

interface NeedRowsProps {
	rows: NeedRow[];
	onOpen: (id: string) => void;
}

export const NeedRows = ({ rows, onOpen }: NeedRowsProps) =>
	rows.map((row) => (
		<button key={row.id} type="button" className="os-row-btn" onClick={() => onOpen(row.id)}>
			<span className="dot needs" />
			<span className="os-row-text">
				<b>{row.title}</b>
				<small className="os-mono">{row.sub}</small>
			</span>
			<span className="c-dim">›</span>
		</button>
	));
