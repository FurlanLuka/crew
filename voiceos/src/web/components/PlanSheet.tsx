import { createContext, useContext, useState } from 'react';
import type { SessionMode } from '../../shared/protocol.js';
import type { Dispatch } from '../types.js';
import type { AskView } from './AskDock.js';
import { Markdown } from './Markdown.js';
import { OwnAnswer, SheetFoot, SheetLookContext, Sheet, useOwnAnswer } from './PromptSheet.js';

type PlanAsk = Extract<AskView, { kind: 'plan' }>;

interface PlanSheetProps {
	ask: PlanAsk;
	dispatch: Dispatch;
}

// The Voice OS tab's board words a plan as a question that keeps planning or approves into the mode
// before Plan: what that mode is, given by the tab (null elsewhere, where the page's own words stay).
export const PlanReturnContext = createContext<SessionMode | null>(null);

// A plan is read before it is approved (debug note 45): its box scrolls, "Read it all" makes it as
// tall as the sheet allows, and Approve stays in view either way.
export const PlanSheet = ({ ask, dispatch }: PlanSheetProps) => {
	const [isExpanded, setIsExpanded] = useState(false);
	const change = useOwnAnswer();
	const afterPlan = useContext(PlanReturnContext);
	const isBoard = useContext(SheetLookContext) === 'board' && afterPlan !== null;

	const answer = (isApproved: boolean, message?: string) =>
		dispatch({ type: 'answer_plan', askId: ask.id, isApproved, ...(message ? { message } : {}) });

	return (
		<Sheet
			kind="plan"
			label="plan"
			tone={isBoard ? 'needs' : 'amber'}
			title={isBoard ? 'Approve the plan?' : 'Plan ready'}
			{...(isBoard
				? { meta: <span className="sh-tool">plan</span> }
				: { reason: 'Read it before it starts' })}
		>
			<div className={`sh-body sh-plan ${isExpanded ? 'open' : ''}`}>
				<Markdown text={ask.plan} />
			</div>
			{isBoard ? (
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
			) : change.isOpen ? (
				<OwnAnswer
					placeholder="What should change? It plans again with your words"
					submitLabel="Send"
					onSubmit={(message) => answer(false, message)}
					onCancel={change.cancel}
				/>
			) : (
				<SheetFoot say="Say “approve” or “change the plan”">
					<button type="button" className="btn ghost" onClick={() => setIsExpanded(!isExpanded)}>
						{isExpanded ? 'Show less' : 'Read it all'}
					</button>
					<button type="button" className="btn" ref={change.openerRef} onClick={change.open}>
						Change the plan…
					</button>
					<button type="button" className="btn primary" onClick={() => answer(true)}>
						Approve
					</button>
				</SheetFoot>
			)}
		</Sheet>
	);
};
