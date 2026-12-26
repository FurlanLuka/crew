// The rows of the Workstreams and Repos pages: the machines that did not answer, then groups of
// what the others hold.
import type { CrewRow, CrewRowGroup } from '../../crew/everywhere.js';
import type { WorkstreamState } from '../../crew/workstreams.js';
import type { Tone } from '../look.js';
import { OsRow } from '../OsRow.js';

const TONES: Record<WorkstreamState['kind'], Tone | undefined> = {
	failed: undefined,
	installing: 'running',
	running: 'good',
	stopped: 'off',
	folder: undefined,
};

interface CrewListProps {
	groups: CrewRowGroup[];
	unread: string[];
	// Whether the row's card is the one beside.
	isOn: (id: string) => boolean;
	onOpen: (row: CrewRow) => void;
}

export const CrewList = ({ groups, unread, isOn, onOpen }: CrewListProps) => (
	<>
		{unread.map((line) => (
			<p key={line} className="os-unread c-dim" role="status">
				{line}
			</p>
		))}
		{groups.map((group) => (
			<section key={group.head} className="os-group" aria-label={group.head}>
				<div className="os-lbl">{group.head}</div>
				{group.rows.map((row) => {
					const open = () => onOpen(row);

					return (
						<OsRow
							key={row.id}
							id={row.id}
							title={row.title}
							sub={row.sub}
							tone={row.state ? TONES[row.state.kind] : undefined}
							isFailed={row.state?.kind === 'failed'}
							state={row.state?.text}
							isOn={isOn(row.id)}
							onPress={open}
							button={{ label: 'Open', press: open, isRow: true }}
						/>
					);
				})}
			</section>
		))}
	</>
);
