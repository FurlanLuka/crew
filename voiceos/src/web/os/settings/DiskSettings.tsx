// Disk: the trash and what crew left behind, each cleared after a confirm that says what goes.
import { useState } from 'react';
import { countOf } from '../../count.js';
import { isOk, type UseCrew, useCrew, useCrewAction } from '../../crew/api.js';
import { Confirm, describeSize, ResultLine } from '../../crew/common.js';
import { countLeftovers, describeLeftovers, type TrashInfo } from '../../crew/settings.js';
import { PerMachine } from './PerMachine.js';

const describeUnread = (read: UseCrew<unknown>): string => (read.reply ? 'Not read' : '…');

const Disk = ({ machine }: { machine: string }) => {
	const trash = useCrew<TrashInfo>(machine, { type: 'trash' });
	const leftovers = useCrew<unknown>(machine, { type: 'clean_dry_run' });
	const action = useCrewAction(machine);
	const [confirming, setConfirming] = useState<'trash' | 'clean' | null>(null);
	const leftCount = countLeftovers(leftovers.data);
	const refused = [trash.reply, leftovers.reply].find((reply) => reply && !isOk(reply)) ?? null;

	const handleDone = () => {
		setConfirming(null);
		trash.refresh();
		leftovers.refresh();
	};

	return (
		<>
			{confirming === 'trash' ? (
				<Confirm
					title="Empty the trash?"
					why={
						<p className="fail-why">
							The removed checkouts in it are deleted for good: {describeSize(trash.data?.bytes)}.
						</p>
					}
					command={{ type: 'trash_empty', confirm: true }}
					actionLabel="Empty the trash"
					run={action.run}
					onCancel={() => setConfirming(null)}
					onDone={handleDone}
				/>
			) : (
				<div className="os-item">
					<div className="os-row">
						<b className="os-grow">Trash</b>
						<span className="c-dim">
							{trash.data?.entries
								? describeSize(trash.data.bytes)
								: trash.data
									? 'Empty'
									: describeUnread(trash)}
						</span>
					</div>
					<small className="c-dim">
						{trash.data?.entries
							? countOf(trash.data.entries, 'removed checkout')
							: 'Removed checkouts wait here'}
					</small>
					<div className="os-btns">
						<button
							type="button"
							className="btn sm"
							disabled={!trash.data?.entries}
							onClick={() => setConfirming('trash')}
						>
							Empty now…
						</button>
					</div>
				</div>
			)}
			{confirming === 'clean' ? (
				<Confirm
					title="Clean up what's left behind?"
					why={
						<ul className="cost">
							{describeLeftovers(leftovers.data).map((line) => (
								<li key={line}>{line}</li>
							))}
						</ul>
					}
					command={{ type: 'clean', confirm: true }}
					actionLabel="Clean up"
					run={action.run}
					onCancel={() => setConfirming(null)}
					onDone={handleDone}
				/>
			) : (
				<div className="os-item">
					<div className="os-row">
						<b className="os-grow">Left behind</b>
						<span className="c-dim">
							{leftCount
								? countOf(leftCount, 'thing')
								: leftovers.data
									? 'Nothing'
									: describeUnread(leftovers)}
						</span>
					</div>
					<small className="c-dim">
						Old checks, logs of removed workstreams, stale locks. crew also clears them by itself
					</small>
					<div className="os-btns">
						<button
							type="button"
							className="btn sm"
							disabled={!leftCount}
							onClick={() => setConfirming('clean')}
						>
							Clean up…
						</button>
					</div>
				</div>
			)}
			{refused && (
				<>
					<ResultLine reply={refused} />
					<div className="os-btns">
						<button type="button" className="btn sm ghost" onClick={handleDone}>
							Try again
						</button>
					</div>
				</>
			)}
			{/* A refusal is the confirm's own to show. */}
			<ResultLine reply={isOk(action.last) ? action.last : null} />
		</>
	);
};

export const DiskSettings = () => (
	<PerMachine>{(machine) => <Disk key={machine} machine={machine} />}</PerMachine>
);
