// Removing a workstream, by hand: what its checkouts hold first, from crew's dry run, then the yes.
import { LOCAL_MACHINE } from '../../../shared/machine-ref.js';
import { useCrew, useCrewAction } from '../../crew/api.js';
import { Confirm } from '../../crew/common.js';
import type { CrewDryRun } from '../../crew/types.js';

interface RemoveWorkstreamProps {
	machine: string;
	machineTitle: string;
	// Its ref on that machine, and the name the card shows.
	local: string;
	name: string;
	isFolder: boolean;
	onCancel: () => void;
	onRemoved: () => void;
}

export const RemoveWorkstream = ({
	machine,
	machineTitle,
	local,
	name,
	isFolder,
	onCancel,
	onRemoved,
}: RemoveWorkstreamProps) => {
	const cost = useCrew<CrewDryRun>(machine, { type: 'rm_workstream_dry_run', ref: local });
	const action = useCrewAction(machine);
	const project = local.split('/')[0];

	return (
		<Confirm
			title={`Remove ${name}${machine === LOCAL_MACHINE ? '' : ` from ${machineTitle}`}?`}
			why={
				<p className="fail-why">
					{cost.data?.last
						? `It is ${project}'s last workstream, so the project goes with it. `
						: ''}
					{isFolder
						? 'Its folder is left alone. '
						: "Its files go to crew's trash and its branches are deleted. git keeps their commits for a while. "}
					Its servers stop first, and its open tasks are closed.
				</p>
			}
			command={{ type: 'rm_workstream', ref: local, confirm: true }}
			cost={cost}
			actionLabel="Remove workstream"
			run={action.run}
			onCancel={onCancel}
			onDone={onRemoved}
		/>
	);
};
