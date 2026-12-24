// The session's settings where the box has no room for chips: one icon in it, and a sheet from the
// bottom with the model, the permission mode and the context, the same switches the chips make.
import { useState } from 'react';
import { describeContextLevel, formatContextUsage } from '../../../shared/context-meter.js';
import { MODE_LABELS } from '../../../shared/modes.js';
import {
	SESSION_MODES,
	type ClientMessage,
	type ContextUsage,
	type State,
} from '../../../shared/protocol.js';
import { describeSessionModel, findCurrentModel, readChipModel } from '../../models.js';
import { CHIP_LABELS, MODE_HINTS, readModeChipProps } from '../ModeChip.js';
import { readModelChipProps } from '../ModelChip.js';
import { CheckIcon, SlidersIcon } from './phone-icons.js';

interface SessionMenuProps {
	state: State;
	sessionRef: string;
	send: (message: ClientMessage) => void;
}

interface SheetProps extends SessionMenuProps {
	onClose: () => void;
}

const ModelSection = ({ state, sessionRef, send, onClose }: SheetProps) => {
	const { model, models, windowTokens, onPick } = readModelChipProps(state, sessionRef, send);

	if (!model) {
		return null;
	}

	const current = findCurrentModel(models, model);

	return (
		<section>
			<h3>Model</h3>
			{models.length === 0 ? (
				<p className="sm-card sm-said">
					{describeSessionModel(readChipModel(models, model), windowTokens)}
				</p>
			) : (
				<div className="sm-card">
					{models.map((choice) => {
						const isOn = choice.id === current?.id;

						return (
							<button
								key={choice.id}
								type="button"
								aria-pressed={isOn}
								className="sm-row"
								onClick={() => {
									if (!isOn) {
										onPick(choice.id);
									}

									onClose();
								}}
							>
								<span>
									<b>{choice.name}</b>
									<small>{choice.description}</small>
								</span>
								{isOn && <CheckIcon />}
							</button>
						);
					})}
				</div>
			)}
		</section>
	);
};

// Stays open after a pick: the line under it says what the mode just chosen does.
const ModeSection = ({ state, sessionRef, send }: SessionMenuProps) => {
	const { mode, canChoose, onPick } = readModeChipProps(state, sessionRef, send);

	if (!canChoose) {
		return null;
	}

	return (
		<section>
			<h3>Permissions</h3>
			<div className="sm-modes">
				{SESSION_MODES.map((option) => (
					<button
						key={option}
						type="button"
						aria-pressed={option === mode}
						aria-label={MODE_LABELS[option]}
						className={option}
						onClick={() => {
							if (option !== mode) {
								onPick(option);
							}
						}}
					>
						{CHIP_LABELS[option]}
					</button>
				))}
			</div>
			<p className="sm-hint" aria-live="polite">
				{MODE_HINTS[mode]}
			</p>
		</section>
	);
};

interface ContextSectionProps {
	context: ContextUsage;
	onCommand: (command: string) => void;
}

const ContextSection = ({ context, onCommand }: ContextSectionProps) => {
	const percent = context.max > 0 ? Math.round((context.used / context.max) * 100) : 0;

	return (
		<section>
			<h3>
				Context
				<span>{formatContextUsage(context)}</span>
			</h3>
			<div className={`sm-meter ${describeContextLevel(context)}`} aria-hidden="true">
				<i style={{ width: `${Math.min(100, percent)}%` }} />
			</div>
			<div className="sm-acts">
				<button type="button" onClick={() => onCommand('/compact')}>
					Compact
				</button>
				<button type="button" onClick={() => onCommand('/clear')}>
					Clear
				</button>
			</div>
		</section>
	);
};

const SessionSheet = (props: SheetProps) => {
	const { state, sessionRef, send, onClose } = props;
	const context = state.sessions[sessionRef]?.context;

	return (
		<dialog
			className="session-menu"
			aria-label="Session settings"
			ref={(dialog) => {
				if (dialog && !dialog.open) {
					dialog.showModal();
				}
			}}
			onClose={onClose}
		>
			<div className="sm-scrim" aria-hidden="true" onClick={onClose} />
			<div className="sm-sheet">
				<header>
					<b>Session</b>
					<button type="button" onClick={onClose}>
						Done
					</button>
				</header>
				<ModelSection {...props} />
				<ModeSection {...props} />
				{context && (
					<ContextSection
						context={context}
						// Both go through Voice OS's own confirm, in the stream behind the sheet.
						onCommand={(text) => {
							send({ type: 'action', action: { type: 'send', ref: sessionRef, text } });
							onClose();
						}}
					/>
				)}
			</div>
		</dialog>
	);
};

export const SessionMenu = (props: SessionMenuProps) => {
	const [isOpen, setIsOpen] = useState(false);
	const { mode } = readModeChipProps(props.state, props.sessionRef, props.send);

	return (
		<>
			<button
				type="button"
				// Skip runs unchecked: it shows with the sheet closed too.
				className={`menu-btn ${mode === 'skip' ? 'skip' : ''}`}
				aria-haspopup="dialog"
				aria-expanded={isOpen}
				aria-label="Model, permissions and context"
				onClick={() => setIsOpen(true)}
			>
				<SlidersIcon />
			</button>
			{isOpen && <SessionSheet {...props} onClose={() => setIsOpen(false)} />}
		</>
	);
};
