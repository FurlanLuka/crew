// The first run's first step, before Chat opens: Claude Code, then voice for those who want it. Nothing
// here is a must.
import { canDictate, canTalk } from '../../shared/voice-keys.js';
import { BareShell } from '../os/BareShell.js';
import { useOsActions } from '../os/os-context.js';
import { VoiceKeys } from '../os/settings/VoiceSettings.js';
import { ClaudeCommands } from './ClaudeCommands.js';
import { describeClaudeStep } from './claude-step.js';
import { SetupRow } from './SetupRow.js';
import { useClaudeStatus } from './use-claude-status.js';

const ClaudeCode = () => {
	const status = useClaudeStatus();
	const step = describeClaudeStep(status);

	return (
		<section className="os-group" aria-label="Claude Code">
			<div className="os-lbl">Claude Code</div>
			<div className="os-item">
				<div className="os-row" role="status">
					<span className={`dot ${step.isReady ? 'good' : 'running'}`} />
					<b className="os-grow">{step.isReady ? 'Installed and signed in' : step.title}</b>
				</div>
				<small className="c-dim">
					{step.isReady
						? 'Every session here is a Claude Code session on your own account.'
						: step.lead}
				</small>
			</div>
			{status && !step.isReady && <ClaudeCommands status={status} />}
		</section>
	);
};

interface GetReadyProps {
	onNext: () => void;
	onSkip: () => void;
}

export const GetReady = ({ onNext, onSkip }: GetReadyProps) => {
	const { missingKeys } = useOsActions();

	return (
		<BareShell>
			<div className="os-body">
				<SetupRow at={0} end={{ label: 'Skip setup', press: onSkip }} />
				<div className="os-cards">
					<section className="os-card os-main" aria-label="Get ready">
						<div className="os-card-head">
							<div className="os-head-text">
								<h2>Welcome to crew</h2>
								<p className="os-sub">Two things before your first project</p>
							</div>
						</div>
						<div className="os-list">
							<div className="setup-ready">
								<ClaudeCode />
								<section className="os-group" aria-label="Voice">
									<div className="os-lbl">Voice · optional</div>
									<div className="home-rows">
										<VoiceKeys />
									</div>
								</section>
								<div className="os-btns">
									<button type="button" className="btn primary" onClick={onNext}>
										{canTalk(missingKeys)
											? 'Continue'
											: canDictate(missingKeys)
												? 'Continue with dictation'
												: "Skip, I'll type"}
									</button>
									<span className="c-dim">Keys stay on this Mac. Settings has them later.</span>
								</div>
							</div>
						</div>
					</section>
				</div>
			</div>
		</BareShell>
	);
};
