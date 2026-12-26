// crew's first run, on this Mac: Claude Code, then the voice keys, then Chat, where Crew does the
// rest. Nothing here is a must: every step can be passed, and leaving it is remembered by crew's server.
import { useCallback, useEffect, useState } from 'react';
import { API_PREFIX, type ApiClaudeStatus, claudeStatusSchema } from '../../api/schema.js';
import { canDictate, canTalk } from '../../shared/voice-keys.js';
import { useOsActions } from '../os/os-context.js';
import { VoiceKeys } from '../os/settings/VoiceSettings.js';
import { useCopy } from '../use-copy.js';
import { describeClaudeStep, INSTALL_COMMAND, SIGN_IN_COMMAND } from './claude-step.js';

const POLL_MS = 3_000;

const TITLES = ['Claude Code', 'Voice', 'Chat'];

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

// Read again every few seconds: installing or signing in happens in a terminal, with this page open.
const useClaudeStatus = (): ApiClaudeStatus | null => {
	const [status, setStatus] = useState<ApiClaudeStatus | null>(null);

	useEffect(() => {
		let isAlive = true;
		let timer: ReturnType<typeof setTimeout> | undefined;

		const read = async () => {
			const parsed = await fetch(`${API_PREFIX}/claude`)
				.then((response) => response.json())
				.then((body) => claudeStatusSchema.safeParse(body))
				.catch(() => null);

			if (!isAlive) {
				return;
			}

			if (parsed?.success) {
				setStatus(parsed.data);
			}

			timer = setTimeout(() => void read(), POLL_MS);
		};

		void read();

		return () => {
			isAlive = false;
			clearTimeout(timer);
		};
	}, []);

	return status;
};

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
			{status && (
				<div className="fr-group">
					{!status.isInstalled && (
						<Command what="Install it in a terminal" command={INSTALL_COMMAND} />
					)}
					<Command
						what={
							status.isInstalled ? 'Run it in a terminal to sign in' : 'Then run it once to sign in'
						}
						command={SIGN_IN_COMMAND}
					/>
				</div>
			)}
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
				crew is made to be talked to. Soniox alone gives you dictation. All three let you have a
				conversation.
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
