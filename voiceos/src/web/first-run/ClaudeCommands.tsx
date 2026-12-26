// What to run in a terminal until Claude Code is installed and signed in, each with its copy button.
import type { ApiClaudeStatus } from '../../api/schema.js';
import { INSTALL_COMMAND, SIGN_IN_COMMAND } from '../../shared/claude-commands.js';
import { useCopy } from '../use-copy.js';

const Command = ({ what, command }: { what: string; command: string }) => {
	const { isCopied, copy } = useCopy(command);

	return (
		<div className="fr-cmd">
			<div>
				<small>{what}</small>
				<code>{command}</code>
			</div>
			<button type="button" className="btn sm" aria-label={`Copy ${command}`} onClick={copy}>
				{isCopied ? 'Copied' : 'Copy'}
			</button>
		</div>
	);
};

export const ClaudeCommands = ({ status }: { status: ApiClaudeStatus }) => (
	<div className="fr-group">
		{!status.isInstalled && <Command what="Install it in a terminal" command={INSTALL_COMMAND} />}
		<Command
			what={status.isInstalled ? 'Run it in a terminal to sign in' : 'Then run it once to sign in'}
			command={SIGN_IN_COMMAND}
		/>
	</div>
);
