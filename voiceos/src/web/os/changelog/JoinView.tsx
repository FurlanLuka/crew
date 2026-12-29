// Picking the entry another one is joined into, for when one piece of work became two.
import { useState } from 'react';
import type { UseCrew } from '../../crew/api.js';
import { type ChangelogList, describeState } from '../../crew/changelog.js';
import { useNow } from '../../use-now.js';
import { usePane } from '../os-context.js';
import { SideFrame } from '../SideFrame.js';

interface JoinViewProps {
	n: number;
	list: UseCrew<ChangelogList>;
}

export const JoinView = ({ n, list }: JoinViewProps) => {
	const { run } = usePane();
	const now = useNow();
	const [picked, setPicked] = useState<number | null>(null);
	const entries = list.data?.entries ?? [];
	const own = entries.find((entry) => entry.n === n);
	const target = entries.find((entry) => entry.n === picked);

	return (
		<SideFrame
			label="Join entries"
			title="Join with another entry"
			sub="For when one piece of work became two entries"
			back={{ label: own?.title ?? 'The entry', go: () => run('entry') }}
			foot={
				<div className="cl-join-foot">
					<p>
						{target && own
							? `“${own.title}” goes into “${target.title}”, with everything recorded for it.`
							: 'Pick the entry this one belongs to.'}
					</p>
					<button
						type="button"
						className="btn primary"
						disabled={!target}
						onClick={() => run('join', { into: String(picked) })}
					>
						Join entries
					</button>
				</div>
			}
		>
			<fieldset className="cl-targets">
				<legend className="sr-only">Entry to join with</legend>
				{entries
					.filter((entry) => entry.n !== n)
					.map((entry) => (
						<label key={entry.n} className="cl-target">
							<input
								type="radio"
								name="changelog-join"
								checked={picked === entry.n}
								onChange={() => setPicked(entry.n)}
							/>
							<span className="cl-text">
								<b>{entry.title}</b>
								<small>{describeState(entry, now)}</small>
							</span>
						</label>
					))}
			</fieldset>
		</SideFrame>
	);
};
