// A call auto mode blocked, docked above the message box like a permission the session asks for
// (the Voice OS tab's session card holds it too): allow it once, or leave it blocked.
import { useContext } from 'react';
import type { Action, Denial } from '../../shared/protocol.js';
import { splitCommand } from '../prompts.js';
import type { Dispatch } from '../types.js';
import { CommandBlock, Sheet, SheetFoot, SheetLookContext } from './PromptSheet.js';

// A blocked shell call's summary is "run <command>": the command alone is what to read.
const SHELL_PREFIX = 'run ';

const readCommand = (denial: Denial): string | null =>
	denial.toolName === 'Bash' && denial.summary.startsWith(SHELL_PREFIX)
		? denial.summary.slice(SHELL_PREFIX.length)
		: null;

interface DenialSheetProps {
	denial: Denial;
	label: string;
	dispatch: Dispatch<Action>;
}

export const DenialSheet = ({ denial, label, dispatch }: DenialSheetProps) => {
	// The Voice OS tab draws a blocked command as the board does: the command to read, under the title.
	const command = useContext(SheetLookContext) === 'board' ? readCommand(denial) : null;

	return (
		<Sheet
			kind="denied"
			label="denied"
			tone="needs"
			title="Auto mode blocked this"
			reason={command ? `${label} tried to run it` : `${label} tried to ${denial.summary}`}
			meta={<span className="sh-tool">{denial.toolName}</span>}
			isRow={!command}
		>
			{command && <CommandBlock segments={splitCommand(command)} />}
			<SheetFoot say="Say “allow it once” or “leave it blocked”">
				<button
					type="button"
					className="btn ghost"
					onClick={() => dispatch({ type: 'dismiss_denial', denialId: denial.id })}
				>
					Leave it blocked
				</button>
				<button
					type="button"
					className="btn primary"
					onClick={() => dispatch({ type: 'allow_denied', denialId: denial.id })}
				>
					Allow once
				</button>
			</SheetFoot>
		</Sheet>
	);
};
