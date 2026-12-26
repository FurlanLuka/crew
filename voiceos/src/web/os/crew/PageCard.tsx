// A page of what crew holds as the big card: its list, the way back to Settings, and the one thing
// it adds.
import type { ReactNode } from 'react';
import { usePane } from '../os-context.js';
import { VoiceBar } from '../VoiceBar.js';

interface PageCardProps {
	sub: string;
	add: { label: string; actionId: string };
	hint: string;
	children: ReactNode;
}

export const PageCard = ({ sub, add, hint, children }: PageCardProps) => {
	const { run, title } = usePane();

	return (
		<section className="os-card os-main os-screen" aria-label={title}>
			<div className="os-card-head is-page">
				<div className="os-head-text">
					<button type="button" className="btn ghost sm os-parent" onClick={() => run('settings')}>
						← Settings
					</button>
					<h2>{title}</h2>
					<p className="os-sub">{sub}</p>
				</div>
				<div className="os-head-actions">
					<button type="button" className="btn" onClick={() => run(add.actionId)}>
						{add.label}
					</button>
				</div>
			</div>
			<div className="os-list">{children}</div>
			<VoiceBar hint={hint} />
		</section>
	);
};
