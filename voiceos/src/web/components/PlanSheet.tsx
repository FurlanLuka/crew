import { createContext, useContext, useState } from 'react';
import type { SessionMode } from '../../shared/protocol.js';
import type { Dispatch } from '../types.js';
import type { AskView } from './AskDock.js';
import { Markdown } from './Markdown.js';
import { SheetFoot, Sheet } from './PromptSheet.js';

type PlanAsk = Extract<AskView, { kind: 'plan' }>;

interface PlanSheetProps {
	ask: PlanAsk;
	dispatch: Dispatch;
}

// The mode an approval goes back to, the one before Plan.
export const PlanReturnContext = createContext<SessionMode>('auto');

// A plan is read before it is approved (debug note 45): its box scrolls, "Read it all" makes it as
// tall as the sheet allows, and Approve stays in view either way.
export const PlanSheet = ({ ask, dispatch }: PlanSheetProps) => {
	const [isExpanded, setIsExpanded] = useState(false);
	const afterPlan = useContext(PlanReturnContext);

	const answer = (isApproved: boolean) =>
		dispatch({ type: 'answer_plan', askId: ask.id, isApproved });

	return (
		<Sheet
			kind="plan"
			label="plan"
			tone="needs"
			title="Approve the plan?"
			meta={<span className="sh-tool">plan</span>}
		>
			<div className={`sh-body sh-plan ${isExpanded ? 'open' : ''}`}>
				<Markdown text={ask.plan} />
			</div>
			<SheetFoot say="Say “approve” or “keep planning”">
				<button type="button" className="btn ghost" onClick={() => setIsExpanded(!isExpanded)}>
					{isExpanded ? 'Show less' : 'Read it all'}
				</button>
				<button type="button" className="btn" onClick={() => answer(false)}>
					Keep planning
				</button>
				<button type="button" className="btn primary" onClick={() => answer(true)}>
					Approve · {afterPlan} mode
				</button>
			</SheetFoot>
		</Sheet>
	);
};
