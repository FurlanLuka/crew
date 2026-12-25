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
	isOffline?: boolean;
	// Its card is the one beside.
	isOn: boolean;
	onPress: () => void;
	button: { label: string; press: () => void };
}

export const OsRow = ({
	id,
	title,
	sub,
	tone,
	state,
	isOffline = false,
	isOn,
	onPress,
	button,
}: OsRowProps) => (
	<div className={`os-list-row ${isOn ? 'is-on' : ''}`} data-ref={id}>
		{/* No state, no dot: its room stays, so the titles line up. */}
		<span className={tone ? `dot ${tone}` : 'os-no-dot'} />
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
		<span className={`os-row-state ${tone ? `tone-${tone}` : ''}`}>{state}</span>
		<button
			type="button"
			className="btn sm"
			aria-label={`${button.label} ${title}`}
			onClick={button.press}
		>
			{button.label}
		</button>
	</div>
);
