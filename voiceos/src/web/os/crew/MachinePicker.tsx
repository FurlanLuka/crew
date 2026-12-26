// Which machine a form or a setting is about: asked only when there is more than one.
import type { CrewMachine } from '../../crew/everywhere.js';

interface MachinePickerProps {
	machines: CrewMachine[];
	value: string;
	onPick: (id: string) => void;
}

export const MachinePicker = ({ machines, value, onPick }: MachinePickerProps) =>
	machines.length > 1 && (
		<label className="os-field">
			<span className="os-lbl">Machine</span>
			<select value={value} onChange={(event) => onPick(event.target.value)}>
				{machines.map((machine) => (
					<option key={machine.id} value={machine.id} disabled={machine.isOffline}>
						{machine.title}
						{machine.isOffline ? ' (offline)' : ''}
					</option>
				))}
			</select>
		</label>
	);
