// The machines sessions run on, live, and why one is out of reach. Adding one is Set up's.
import { SETUP_PATH } from '../nav.js';
import { useOverview } from '../os-context.js';
import { lookOfMachine } from './sections.js';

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
			{machines.map((machine) => {
				const look = lookOfMachine(machine);

				return (
					<div key={machine.id} className="os-item" data-machine={machine.id}>
						<div className="os-row">
							<span className={`dot ${look.tone}`} />
							<b className="os-grow">{machine.name}</b>
							<span className={`tone-${look.tone}`}>{look.state}</span>
						</div>
						<small className="c-dim">
							{[machine.host, machine.detail].filter(Boolean).join(' · ')}
						</small>
					</div>
				);
			})}
			<div className="os-btns">
				<a className="btn sm" href={SETUP_PATH}>
					Add a machine in Set up
				</a>
			</div>
		</>
	);
};
