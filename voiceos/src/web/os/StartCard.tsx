// Starting a session: the machine first, then one of its inactive sessions or a new plain one.
import type { ToolViewProps } from './workspace/define-tool.js';
import { type FormEvent, useMemo, useState } from 'react';
import { MAX_NAME_LENGTH } from '../../shared/fields.js';
import { countOf } from '../count.js';
import { type StartMachine, type StartOptions, toStartOptions } from './manage.js';
import { useOverview, usePane } from './os-context.js';
import { SideFrame } from './SideFrame.js';
import { useIsMakingPlain } from './started.js';
import { useLiveReport } from './use-live-report.js';
import { useTurnGuard } from './use-turn-guard.js';

const describeMachine = (machine: StartMachine): string => {
	if (machine.isOffline) {
		return machine.detail ?? 'out of reach';
	}

	return machine.inactive > 0 ? `${countOf(machine.inactive, 'session')} to activate` : 'ready';
};

const MachineRow = ({ machine }: { machine: StartMachine }) => {
	const { run } = usePane();
	const tone = machine.isOffline ? 'off' : 'good';

	return (
		<button
			type="button"
			className="os-row-btn"
			data-machine={machine.id}
			disabled={machine.isOffline}
			onClick={() => run(`pick:${machine.id}`)}
		>
			<span className={`dot ${tone}`} />
			<span className="os-row-text">
				<b>{machine.name}</b>
				<small>{describeMachine(machine)}</small>
			</span>
			{machine.isOffline ? (
				<span className="os-row-state tone-off">Offline</span>
			) : (
				<span className="c-dim" aria-hidden="true">
					›
				</span>
			)}
		</button>
	);
};

const NewPlainSession = ({ data }: { data: StartOptions }) => {
	const { run } = usePane();
	const guard = useTurnGuard();
	const [dir, setDir] = useState('');
	const [name, setName] = useState(data.name);
	const isStarting = useIsMakingPlain() || guard.isHeld('start');

	const start = (event: FormEvent) => {
		event.preventDefault();
		guard.hold('start', () => run('start_plain', { dir: dir.trim(), name: name.trim() }));
	};

	return (
		<form className="os-item" onSubmit={start}>
			<div className="os-row">
				<b className="os-grow">New plain session</b>
			</div>
			<label className="os-field">
				<span className="os-lbl">Folder</span>
				<input
					value={dir}
					placeholder="~"
					autoCapitalize="off"
					autoCorrect="off"
					spellCheck={false}
					onChange={(event) => setDir(event.target.value)}
				/>
			</label>
			{data.folders.length > 0 && (
				<section className="os-tabs" aria-label="Recent folders">
					{data.folders.map((folder) => (
						<button
							key={folder}
							type="button"
							className="os-tab os-mono"
							aria-pressed={dir === folder}
							onClick={() => setDir(folder)}
						>
							{folder}
						</button>
					))}
				</section>
			)}
			<label className="os-field">
				<span className="os-lbl">Name</span>
				<input
					value={name}
					placeholder="research"
					maxLength={MAX_NAME_LENGTH}
					onChange={(event) => setName(event.target.value)}
				/>
			</label>
			<div className="os-btns">
				<button type="submit" className="btn sm primary" disabled={isStarting}>
					{isStarting ? 'Starting…' : 'Start'}
				</button>
			</div>
		</form>
	);
};

export const StartCard = ({
	data: loaded,
	fields,
	report,
}: ToolViewProps<StartOptions, { machine?: string; name?: string }>) => {
	const overview = useOverview();
	const { run } = usePane();
	const guard = useTurnGuard();
	const fresh = useMemo(
		() =>
			overview.isLoaded && !overview.error
				? toStartOptions(overview, { machine: fields.machine, name: fields.name })
				: null,
		[overview, fields.machine, fields.name],
	);
	const data = fresh ?? loaded;
	const { machine, machines } = data;

	useLiveReport(fresh, report);

	if (!machine) {
		return (
			<SideFrame label="Start a session">
				{data.missing && <div className="os-item c-dim">No machine is called {data.missing}.</div>}
				{machines.map((each) => (
					<MachineRow key={each.id} machine={each} />
				))}
			</SideFrame>
		);
	}

	return (
		<SideFrame
			label="Start a session"
			{...(machines.length > 1 ? { back: { label: 'Machines', go: () => run('machines') } } : {})}
		>
			{machine.isOffline ? (
				<div className="os-item c-dim">
					{machine.name} is offline. {machine.detail}
				</div>
			) : (
				<>
					{data.inactive.map((each) => (
						<div key={each.ref} className="os-item" data-ref={each.ref}>
							<div className="os-row">
								<b className="os-grow">{each.label}</b>
								<button
									type="button"
									className="btn sm"
									aria-label={`Activate ${each.label}`}
									disabled={guard.isHeld(each.ref)}
									onClick={() => guard.hold(each.ref, () => run(`activate:${each.ref}`))}
								>
									Activate
								</button>
							</div>
							<small className="c-dim">{each.sub}</small>
						</div>
					))}
					<NewPlainSession key={machine.id} data={data} />
				</>
			)}
		</SideFrame>
	);
};
