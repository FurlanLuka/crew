// The session's model, beside its permission mode: tap it, pick another, the same switch /model
// makes. The state says the model Claude Code reported; the chip follows it, so a pick shows once
// the session has taken it. The menu is the list the session's Claude Code gave; before it has one
// (or from an older remote) the chip only says the model.
import { useCallback, useRef, useState } from 'react';
import type { ClientMessage, SessionModel, State } from '../../shared/protocol.js';
import { describeSessionModel, findCurrentModel, readChipModel } from '../models.js';
import { useDismiss } from '../use-dismiss.js';

interface ModelChipProps {
	// What Claude Code reported; null before its first report: no chip.
	model: string | null;
	models: SessionModel[];
	// The context meter's window, for the 1M suffix.
	windowTokens: number | null;
	// The name alone, no 1M: where the chip shares a line with the words.
	isShort?: boolean;
	onPick: (model: string) => void;
}

// The cockpit's State as the chip's props; the Voice OS tab gives the chat API's.
export const readModelChipProps = (
	state: State,
	sessionRef: string,
	send: (message: ClientMessage) => void,
): ModelChipProps => {
	const session = state.sessions[sessionRef];

	return {
		model: session?.model ?? null,
		models: session?.models ?? [],
		windowTokens: session?.context?.max ?? null,
		onPick: (model) =>
			send({ type: 'action', action: { type: 'set_model', ref: sessionRef, model } }),
	};
};

export const ModelChip = ({
	model,
	models,
	windowTokens,
	isShort = false,
	onPick,
}: ModelChipProps) => {
	const [isOpen, setIsOpen] = useState(false);
	const wrapRef = useRef<HTMLDivElement | null>(null);
	const closeMenu = useCallback(() => setIsOpen(false), []);

	useDismiss(isOpen, wrapRef, closeMenu);

	if (!model) {
		return null;
	}

	const said = describeSessionModel(readChipModel(models, model), windowTokens);
	const label = isShort ? said.replace(/ · 1M$/, '') : said;
	const current = findCurrentModel(models, model);

	if (models.length === 0) {
		return (
			<div className="perm-wrap model-wrap">
				<span className="perm-chip model-chip" title={`Model: ${model}`}>
					{label}
				</span>
			</div>
		);
	}

	const pick = (next: string) => {
		setIsOpen(false);

		if (next !== current?.id) {
			onPick(next);
		}
	};

	return (
		<div className="perm-wrap model-wrap" ref={wrapRef}>
			<button
				type="button"
				className="perm-chip model-chip"
				aria-haspopup="menu"
				aria-expanded={isOpen}
				aria-label={`Model: ${said}`}
				title={`Model: ${model}`}
				onClick={() => setIsOpen((open) => !open)}
			>
				{label}
			</button>
			{isOpen ? (
				<div className="perm-menu" role="menu">
					{models.map((choice) => {
						const isOn = choice.id === current?.id;

						return (
							<button
								key={choice.id}
								type="button"
								role="menuitemradio"
								aria-checked={isOn}
								className={`perm-option ${isOn ? 'on' : ''}`}
								onClick={() => pick(choice.id)}
							>
								<span className="name">{choice.name}</span>
								<span className="hint">{choice.description}</span>
							</button>
						);
					})}
				</div>
			) : null}
		</div>
	);
};
