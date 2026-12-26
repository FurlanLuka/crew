// The first run's row, over whatever the page shows: its four steps, what to do now, and the way out.
// Once the project's session is open it says so instead, until closed.
import { SETUP_STEPS } from './steps.js';

interface RowButton {
	label: string;
	press: () => void;
}

export interface SetupRowProps {
	// The step it is at; null: done.
	at: number | null;
	// What to do now: the step's own line when left out, the closing words once done.
	now?: string;
	// Goes on past the step.
	next?: RowButton | undefined;
	end: RowButton;
}

export const SetupRow = ({ at, now, next, end }: SetupRowProps) => (
	<section className="os-card setup-row" aria-label="First project setup">
		<div className="setup-head">
			<h3>{at === null ? 'You’re all set' : 'Set up your first project'}</h3>
			<span className="os-grow">{at !== null && `${at + 1} of ${SETUP_STEPS.length}`}</span>
			{next && (
				<button type="button" className="btn sm" onClick={next.press}>
					{next.label}
				</button>
			)}
			<button type="button" className="btn ghost sm" onClick={end.press}>
				{end.label}
			</button>
		</div>
		{at === null ? (
			<p className="setup-done" role="status">
				{now}
			</p>
		) : (
			<ol className="setup-steps">
				{SETUP_STEPS.map(({ title, does }, index) => (
					<li
						key={title}
						className="setup-step"
						data-state={index < at ? 'done' : index === at ? 'now' : 'next'}
						aria-current={index === at ? 'step' : undefined}
					>
						<span className="setup-mark" aria-hidden="true">
							{index < at ? '✓' : index + 1}
						</span>
						<span>
							<b>{title}</b>
							<small role={index === at ? 'status' : undefined}>
								{index === at ? (now ?? does) : does}
							</small>
						</span>
					</li>
				))}
			</ol>
		)}
	</section>
);
