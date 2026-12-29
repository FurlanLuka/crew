// Sessions and All tasks: at the sidebar's foot, or in the top bar while there is none.
import { ROOT } from './tools/registry.js';
import { useRootChip } from './use-root-chip.js';

interface ListButtonsProps {
	className: string;
	// crew's server is out of reach, so a list would only fail to load.
	isDisabled?: boolean;
}

export const ListButtons = ({ className, isDisabled = false }: ListButtonsProps) => {
	const roots = useRootChip();

	return (
		<div className={`os-lists ${className}`}>
			<button
				type="button"
				className="os-pane-btn"
				disabled={isDisabled || !roots.has(ROOT.sessions)}
				onClick={() => roots.run(ROOT.sessions)}
			>
				Sessions
			</button>
			<button
				type="button"
				className="os-pane-btn"
				disabled={isDisabled || !roots.has(ROOT.tasks)}
				onClick={() => roots.run(ROOT.tasks)}
			>
				All tasks
			</button>
		</div>
	);
};
