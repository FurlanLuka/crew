// A session or task asked for by name, when more than one matches (or none): each opens its card.
import type { ToolViewProps } from './workspace/define-tool.js';
import { usePane } from './os-context.js';
import type { FindPaneData } from './tools/list-tools.js';
import { VoiceBar } from './VoiceBar.js';

export const FindCard = ({ data, fields }: ToolViewProps<FindPaneData, { name: string }>) => {
	const { run } = usePane();

	return (
		<section className="os-card os-main os-screen" aria-label={`Sessions called ${fields.name}`}>
			<div className="os-card-head">
				<div className="os-head-text">
					<h2>“{fields.name}”</h2>
					<p className="os-sub">
						{data.matches.length === 0
							? 'Nothing is called that.'
							: 'More than one matches: pick one'}
					</p>
				</div>
			</div>
			<div className="os-list os-matches">
				{data.matches.map((match) => (
					<button
						key={match.ref}
						type="button"
						className="os-row-btn"
						onClick={() => run(`open:${match.ref}`)}
					>
						<span className={`dot ${match.tone}`} />
						<span className="os-row-text">
							<b>{match.title}</b>
							<small>{match.sub}</small>
						</span>
						<span className={`os-row-state tone-${match.tone}`}>{match.state}</span>
						<span className="c-dim">›</span>
					</button>
				))}
			</div>
			<VoiceBar hint="Say which to open" />
		</section>
	);
};
