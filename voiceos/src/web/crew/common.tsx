// What the cards that run crew commands share: crew's answer after an action, the confirm every
// removal goes through (with what it costs), and the failure block.
import { type ReactNode, useEffect, useRef, useState, type RefObject } from 'react';
import type { SetupCommand } from '../../crew/commands.js';
import {
	describeRefusal,
	findRefusal,
	isOk,
	readCrewLine,
	type CrewReply,
	type UseCrew,
} from './api.js';
import { describeCost, formatBytes } from './readers.js';

interface ResultLineProps {
	reply: CrewReply | null;
}

// crew's own words after a mutation: what it did, or why it refused.
export const ResultLine = ({ reply }: ResultLineProps) => {
	if (!reply) {
		return null;
	}

	const line = readCrewLine(reply);

	return (
		<p className={`result-line ${isOk(reply) ? 'ok' : 'bad'}`} role="status">
			{isOk(reply)
				? `✓ ${line || 'Done.'}`
				: `! ${line ? describeRefusal(reply) : 'crew refused.'}`}
		</p>
	);
};

export const describeSize = (bytes: number | undefined): string =>
	bytes === undefined ? '' : formatBytes(bytes);

interface ConfirmProps {
	title: string;
	why: ReactNode;
	command: SetupCommand;
	// What it costs: its dry run, read by the card that opens this.
	cost?: UseCrew<unknown>;
	actionLabel: string;
	// A purge needs the word typed, not a click.
	typed?: string;
	onDone: (reply: CrewReply) => void;
	onCancel: () => void;
	run: (command: SetupCommand) => Promise<CrewReply>;
}

// The button that asked is gone or hidden by now: the keyboard goes on from the question.
export const useFocusOnOpen = (box: RefObject<HTMLElement | null>): void => {
	useEffect(() => {
		box.current?.focus({ preventScroll: true });
	}, [box]);
};

// Nothing is deleted without asking, and the asking says what it costs.
export const Confirm = ({
	title,
	why,
	command,
	cost,
	actionLabel,
	typed,
	onDone,
	onCancel,
	run,
}: ConfirmProps) => {
	const [word, setWord] = useState('');
	const [isBusy, setIsBusy] = useState(false);
	const [reply, setReply] = useState<CrewReply | null>(null);
	const rows = cost?.data ? describeCost(cost.data) : [];
	const box = useRef<HTMLDivElement>(null);
	const isPriced = !cost?.isLoading;

	useFocusOnOpen(box);

	// Opened at the foot of a card, its buttons could be below the edge, and its cost makes it taller.
	useEffect(() => {
		box.current?.scrollIntoView({ block: 'nearest' });
	}, [isPriced]);

	const isTypedOk = !typed || word.trim() === typed;

	const confirm = async () => {
		setIsBusy(true);
		const next = await run(command);
		setIsBusy(false);
		setReply(next);

		if (isOk(next)) {
			onDone(next);
		}
	};

	return (
		<div ref={box} className="confirm" role="dialog" tabIndex={-1} aria-label={title}>
			<b className="confirm-title">{title}</b>
			<div className="fail">
				<div className="fail-why">{why}</div>
				{cost?.isLoading && <p className="m">Working out what it costs…</p>}
				{rows.length > 0 && (
					<ul className="cost">
						{rows.map((row) => (
							<li key={row.label}>
								<b>{row.label}</b> <span className="m">{row.detail}</span>
							</li>
						))}
					</ul>
				)}
				{cost?.reply && !isOk(cost.reply) && <p className="m">{readCrewLine(cost.reply)}</p>}
			</div>
			{typed && (
				<label className="field">
					<span>Type {typed} to confirm</span>
					<input
						type="text"
						autoComplete="off"
						value={word}
						aria-label={`Type ${typed} to confirm`}
						onChange={(event) => setWord(event.target.value)}
					/>
				</label>
			)}
			<ResultLine reply={findRefusal(reply)} />
			<div className="form-actions">
				<button
					type="button"
					className="btn danger"
					disabled={isBusy || !isTypedOk}
					onClick={() => void confirm()}
				>
					{isBusy ? 'Working…' : actionLabel}
				</button>
				<button type="button" className="btn ghost" onClick={onCancel}>
					Cancel
				</button>
			</div>
		</div>
	);
};

interface FailBlockProps {
	title: string;
	when?: string;
	steps?: { name: string; status: 'ok' | 'bad' | 'skip' }[];
	log?: string;
	why: string;
	children: ReactNode;
}

// Every failure has the same block: what failed and when, the step it stopped at, the last
// lines of the log, one sentence on why, then the ways out.
export const FailBlock = ({ title, when, steps, log, why, children }: FailBlockProps) => (
	<div className="fail" role="alert">
		<div className="fail-h">
			<span className="dot ask" />
			<b>{title}</b>
			{when && <span className="m">{when}</span>}
		</div>
		{steps && steps.length > 0 && (
			<div className="fail-steps">
				{steps.map((step) => (
					<span key={step.name} className={step.status === 'skip' ? '' : step.status}>
						{step.name}
					</span>
				))}
			</div>
		)}
		{log && <pre className="log">{log}</pre>}
		<p className="fail-why">{why}</p>
		<div className="row-actions">{children}</div>
	</div>
);

export const formatAgo = (iso: string | undefined, now = Date.now()): string => {
	if (!iso) {
		return '';
	}

	const ms = now - Date.parse(iso);

	if (Number.isNaN(ms)) {
		return '';
	}

	const minutes = Math.round(ms / 60_000);

	if (minutes < 1) {
		return 'just now';
	}

	if (minutes < 60) {
		return `${minutes}m ago`;
	}

	const hours = Math.round(minutes / 60);

	return hours < 48 ? `${hours}h ago` : `${Math.round(hours / 24)} days ago`;
};
