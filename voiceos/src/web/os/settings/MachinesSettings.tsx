// The machines sessions run on, live, and why one is out of reach. One is added here by its SSH
// address, and removed by hand: an unreachable one can't be asked about.
import { type FormEvent, useState } from 'react';
import type { ApiMachine } from '../../../api/schema.js';
import { LOCAL_MACHINE } from '../../../shared/machine-ref.js';
import { isValidHost } from '../../../shared/machines.js';
import { isOk, useCrewAction } from '../../crew/api.js';
import { Confirm, ResultLine } from '../../crew/common.js';
import { AskCrewRows } from '../crew/AskCrewRows.js';
import { useOsActions, useOverview } from '../os-context.js';
import { lookOfMachine } from './sections.js';

const MachineItem = ({ machine }: { machine: ApiMachine }) => {
	const { toast } = useOsActions();
	const action = useCrewAction(LOCAL_MACHINE);
	const [isRemoving, setIsRemoving] = useState(false);
	const look = lookOfMachine(machine);

	if (isRemoving) {
		return (
			<Confirm
				title={`Remove ${machine.name}?`}
				why={
					<p className="fail-why">
						This Mac stops driving it. Nothing on the machine is deleted: its sessions keep running
						there.
					</p>
				}
				command={{ type: 'machines_rm', id: machine.id, confirm: true }}
				actionLabel="Remove machine"
				run={action.run}
				onCancel={() => setIsRemoving(false)}
				onDone={() => toast(`Removed ${machine.name}`, 'good')}
			/>
		);
	}

	return (
		<div className="os-item" data-machine={machine.id}>
			<div className="os-row">
				<span className={`dot ${look.tone}`} />
				<b className="os-grow">{machine.name}</b>
				<span className={`tone-${look.tone}`}>{look.state}</span>
				<button
					type="button"
					className="btn sm ghost"
					aria-label={`Remove ${machine.name}`}
					onClick={() => setIsRemoving(true)}
				>
					Remove…
				</button>
			</div>
			<small className="c-dim">{[machine.host, machine.detail].filter(Boolean).join(' · ')}</small>
		</div>
	);
};

const AddMachine = () => {
	const { toast } = useOsActions();
	const action = useCrewAction(LOCAL_MACHINE);
	const [isOpen, setIsOpen] = useState(false);
	const [host, setHost] = useState('');
	const [name, setName] = useState('');
	const address = host.trim();

	if (!isOpen) {
		return (
			<div className="os-btns">
				<button type="button" className="btn sm" onClick={() => setIsOpen(true)}>
					Add a machine
				</button>
			</div>
		);
	}

	const close = () => {
		setIsOpen(false);
		setHost('');
		setName('');
		action.clear();
	};

	const connect = async (event: FormEvent) => {
		event.preventDefault();

		const title = name.trim();
		const added = await action.run({
			type: 'machines_add',
			host: address,
			...(title ? { name: title } : {}),
		});

		if (isOk(added)) {
			toast(`Connecting to ${title || address}`, 'good');
			close();
		}
	};

	return (
		<form className="os-item os-form" onSubmit={(event) => void connect(event)}>
			<b>Add a machine</b>
			<p>
				Install crew there and run <code>crew server remote</code>. This Mac then connects over SSH
				with your keys.
			</p>
			<label className="os-field">
				<span className="os-lbl">SSH address</span>
				<input
					// biome-ignore lint/a11y/noAutofocus: the form opens on request; typing is next.
					autoFocus
					autoComplete="off"
					autoCapitalize="off"
					spellCheck={false}
					placeholder="dev@build-box"
					value={host}
					onChange={(event) => setHost(event.target.value)}
				/>
			</label>
			<label className="os-field">
				<span className="os-lbl">Name</span>
				<input
					autoComplete="off"
					placeholder="Build box"
					value={name}
					onChange={(event) => setName(event.target.value)}
				/>
			</label>
			<ResultLine reply={action.last && !isOk(action.last) ? action.last : null} />
			<div className="os-btns">
				<button
					type="submit"
					className="btn sm primary"
					disabled={!isValidHost(address) || action.isBusy}
				>
					{action.isBusy ? 'Connecting…' : 'Connect'}
				</button>
				<button type="button" className="btn sm ghost" onClick={close}>
					Cancel
				</button>
			</div>
		</form>
	);
};

export const MachinesSettings = () => {
	const { machines } = useOverview();

	return (
		<>
			<div className="os-item">
				<div className="os-row">
					<span className="dot good" />
					<b className="os-grow">This Mac</b>
					<span className="tone-good">Connected</span>
				</div>
				<small className="c-dim">Runs crew's server</small>
			</div>
			{machines.map((machine) => (
				<MachineItem key={machine.id} machine={machine} />
			))}
			<AddMachine />
			{machines.length > 0 && (
				<AskCrewRows
					asks={[
						machines.length === 1
							? `Rename the machine ${machines[0]?.name} to `
							: 'Rename the machine ',
					]}
				/>
			)}
		</>
	);
};
