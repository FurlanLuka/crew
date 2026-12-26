// crew on one machine: a new release, its backups and a restore, this machine's addresses, the dev
// proxy, disk (trash and leftovers), moving to another machine, pre-2.0 layouts, crew's own log, and
// uninstall.
import { useState } from 'react';
import { LOCAL_MACHINE } from '../../shared/machine-ref.js';
import { PageHead, type SetupContext } from '../crew/common.js';
import { BackupsSection } from '../crew/settings/BackupsSection.js';
import { CrewLog } from './settings/CrewLog.js';
import { DiskSection } from '../crew/settings/DiskSection.js';
import { MachineConfig } from '../crew/settings/MachineConfig.js';
import { MigrateSection } from './settings/MigrateSection.js';
import { MoveSection } from './settings/MoveSection.js';
import { UninstallSection } from '../crew/settings/UninstallSection.js';
import { UpdateRow } from '../crew/settings/UpdateRow.js';

export const SettingsPage = ({ ctx }: { ctx: SetupContext }) => {
	const [isUninstalled, setIsUninstalled] = useState(false);
	const isLocal = ctx.machine === LOCAL_MACHINE;

	if (isUninstalled) {
		return (
			<section className="page" aria-label="crew is uninstalled">
				<PageHead
					title="crew is uninstalled"
					lead="Its server is stopping, so this page stops answering. To come back, install crew again and run crew."
				/>
			</section>
		);
	}

	return (
		<section className="page cfg" aria-label="Settings">
			<PageHead title="Settings" lead={`crew on ${ctx.machineTitle}.`} />
			{isLocal && <UpdateRow />}
			{isLocal && <BackupsSection />}
			<MachineConfig ctx={ctx} />
			<DiskSection ctx={ctx} />
			<MoveSection ctx={ctx} />
			<MigrateSection ctx={ctx} />
			<CrewLog ctx={ctx} />
			{isLocal && <UninstallSection onUninstalled={() => setIsUninstalled(true)} />}
		</section>
	);
};
