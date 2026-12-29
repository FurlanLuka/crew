// Asking for the conversations held before the changelog began: how many there are, what reading them
// takes, and how far back to go.
import { useState } from 'react';
import { readMachine, toLocalRef } from '../../../shared/machine-ref.js';
import { findRefusal, type UseCrew, useCrew } from '../../crew/api.js';
import {
	type ChangelogList,
	type EarlierConversations,
	type EarlierSpan,
	countUnreadable,
	listEarlierSpans,
} from '../../crew/changelog.js';
import { ResultLine } from '../../crew/common.js';
import { countOf } from '../../count.js';
import { useNow } from '../../use-now.js';
import { usePane } from '../os-context.js';
import { SideFrame } from '../SideFrame.js';

interface EarlierViewProps {
	workstream: string;
	list: UseCrew<ChangelogList>;
}

export const EarlierView = ({ workstream, list }: EarlierViewProps) => {
	const { run } = usePane();
	const now = useNow();
	const [picked, setPicked] = useState<EarlierSpan | null>(null);
	const { data, reply } = useCrew<EarlierConversations>(readMachine(workstream), {
		type: 'changelog_backfill',
		ref: toLocalRef(workstream),
		dry_run: true,
	});
	const spans = data ? listEarlierSpans(data.conversations, now) : [];
	const span = spans.find(({ id }) => id === picked) ?? spans[0];
	const failed = countUnreadable(list.data?.backfill ?? null);

	return (
		<SideFrame
			label="Earlier conversations"
			title="Add earlier conversations"
			sub="What you did here before the changelog began"
			back={{ label: 'Changelog', go: () => run('list') }}
			foot={
				span && (
					<div className="cl-join-foot">
						<p>
							Claude Sonnet reads them one after the other, on your Claude plan. Many of them take a
							while and count toward its limit; you can stop at any time. Their words are then kept
							in the changelog until you delete them.
						</p>
						<button
							type="button"
							className="btn primary"
							onClick={() => run(span.id === 'recent' ? 'read_recent' : 'read_all')}
						>
							Add {countOf(span.count, 'conversation')}
						</button>
					</div>
				)
			}
		>
			<ResultLine reply={findRefusal(reply)} />
			{!reply && <p className="os-foot-note c-dim">Looking for them…</p>}
			{data && !span && (
				<p className="os-foot-note c-dim">
					No earlier conversations left to add. Claude Code deletes old ones after a while.
				</p>
			)}
			{span && (
				<fieldset className="cl-targets">
					<legend className="sr-only">How far back</legend>
					{spans.map((each) => (
						<label key={each.id} className="cl-target">
							<input
								type="radio"
								name="changelog-earlier"
								checked={each.id === span.id}
								onChange={() => setPicked(each.id)}
							/>
							<span className="cl-text">
								<b>{each.label}</b>
								<small>{each.detail}</small>
							</span>
						</label>
					))}
				</fieldset>
			)}
			{span && failed > 0 && (
				<p className="os-foot-note c-dim">
					{countOf(failed, 'conversation')} could not be read last time and will be tried again.
				</p>
			)}
		</SideFrame>
	);
};
