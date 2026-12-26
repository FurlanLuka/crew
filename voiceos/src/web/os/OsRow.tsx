// One row of a list in the big card (Sessions, All tasks, Settings): the row itself is one press, its
// button at the end another. The row's press is a button stretched over it, so both take the keyboard.
import type { Tone } from './look.js';

interface OsRowProps {
	id: string;
	title: string;
	sub: string;
	// Left out: the row has no state to show.
	tone?: Tone | undefined;
	state?: string | undefined;
	// Something broke (a server, an install): the one row drawn red, no tone of a session's.
	isFailed?: boolean;
	isOffline?: boolean;
	// Its card is the one beside.
	isOn: boolean;
	onPress: () => void;
	// `isRow`: the row's own press does the same, so a small screen drops the button.
	button: { label: string; press: () => void; isRow?: boolean };
	// A quieter second one, before it.
	extra?: { label: string; press: () => void } | undefined;
}

export const OsRow = ({
	id,
	title,
	sub,
	tone,
	state,
	isFailed = false,
	isOffline = false,
	isOn,
	onPress,
	button,
	extra,
}: OsRowProps) => (
	<div className={`os-list-row ${isOn ? 'is-on' : ''}`} data-ref={id}>
		{/* No state, no dot: its room stays, so the titles line up. */}
		<span className={isFailed ? 'dot ask' : tone ? `dot ${tone}` : 'os-no-dot'} />
		<button
			type="button"
			className="os-row-text os-row-press"
			aria-pressed={isOn}
			onClick={onPress}
		>
			<b>{title}</b>
			<small>
				{sub}
				{isOffline && <span className="c-crit"> · offline</span>}
			</small>
		</button>
		<span className={`os-row-state ${isFailed ? 'c-crit' : tone ? `tone-${tone}` : ''}`}>
			{state}
		</span>
		{extra && (
			<button
				type="button"
				className="btn sm ghost"
				aria-label={`${extra.label} ${title}`}
				onClick={extra.press}
			>
				{extra.label}
			</button>
		)}
		<button
			type="button"
			className={`btn sm ${button.isRow ? 'is-row' : ''}`}
			aria-label={`${button.label} ${title}`}
			onClick={button.press}
		>
			{button.label}
		</button>
	</div>
);
