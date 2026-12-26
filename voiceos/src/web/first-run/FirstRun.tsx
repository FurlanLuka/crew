// crew's first run, on this Mac: Claude Code, then the voice keys, then Chat, where Crew does the
// rest. Nothing here is a must: every step can be passed, and leaving it is remembered by crew's server.
import { useCallback, useEffect, useState } from 'react';
import { API_PREFIX } from '../../api/schema.js';
import { canDictate, canTalk } from '../../shared/voice-keys.js';
import { useOsActions } from '../os/os-context.js';
import { VoiceKeys } from '../os/settings/VoiceSettings.js';
import { ClaudeCommands } from './ClaudeCommands.js';
import { describeClaudeStep } from './claude-step.js';
import { useClaudeStatus } from './use-claude-status.js';

const TITLES = ['Claude Code', 'Voice', 'Chat'];

const ClaudeStep = ({ onNext }: { onNext: () => void }) => {
	const status = useClaudeStatus();
	const step = describeClaudeStep(status);

	useEffect(() => {
		if (step.isReady) {
			onNext();
		}
	}, [step.isReady, onNext]);

	return (
		<div className="fr-col">
			<h1>{step.title}</h1>
			<p className="fr-lead">{step.lead}</p>
			{status && <ClaudeCommands status={status} />}
			<div className="fr-actions">
				<span className="fr-wait" role="status">
					<span className="dot running" />
					{status ? 'Checking. This moves on by itself.' : 'Checking…'}
				</span>
				<button type="button" className="btn ghost" onClick={onNext}>
					Continue anyway
				</button>
			</div>
		</div>
	);
};

const VoiceStep = ({ isLeaving, onNext }: { isLeaving: boolean; onNext: () => void }) => {
	const { missingKeys } = useOsActions();
	const isTalking = canTalk(missingKeys);

	return (
		<div className="fr-col">
			<h1>Add your voice keys</h1>
			<p className="fr-lead">
				crew is made to be talked to. Start with Soniox: it turns your voice into text. Add the
				other two to have a conversation.
			</p>
			<div className="fr-keys">
				<VoiceKeys />
			</div>
			<div className="fr-actions">
				<span className="m">Keys stay on this Mac. Settings has them later.</span>
				<button
					type="button"
					className={`btn ${isTalking ? 'primary' : ''}`}
					disabled={isLeaving}
					onClick={onNext}
				>
					{isTalking
						? 'Start talking'
						: canDictate(missingKeys)
							? 'Continue with dictation'
							: "Skip, I'll type"}
				</button>
			</div>
		</div>
	);
};

export const FirstRun = ({ onDone }: { onDone: () => void }) => {
	const [step, setStep] = useState<'claude' | 'voice'>('claude');
	const [isLeaving, setIsLeaving] = useState(false);
	const at = step === 'claude' ? 0 : 1;
	const toVoice = useCallback(() => setStep('voice'), []);

	// Not kept (crew's server is away): Chat opens all the same, and the next visit asks again.
	const leave = async () => {
		setIsLeaving(true);
		await fetch(`${API_PREFIX}/onboarded`, { method: 'POST' }).catch(() => undefined);
		onDone();
	};

	return (
		<main className="first-run" data-stage={step} aria-label="First run">
			<div className="wordmark" aria-hidden="true">
				crew
			</div>
			<ol className="fr-progress" aria-label="First run">
				{TITLES.map((title, index) => (
					<li
						key={title}
						data-state={index < at ? 'done' : index === at ? 'now' : 'next'}
						aria-current={index === at ? 'step' : undefined}
					>
						{title}
					</li>
				))}
			</ol>
			<section className="fr-stage" key={step}>
				{step === 'claude' ? (
					<ClaudeStep onNext={toVoice} />
				) : (
					<VoiceStep isLeaving={isLeaving} onNext={() => void leave()} />
				)}
			</section>
		</main>
	);
};
