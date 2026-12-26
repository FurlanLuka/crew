// Uninstall, on this Mac only: ~/.crew kept or deleted, each behind a typed confirm.
import { useState } from 'react';
import { LOCAL_MACHINE } from '../../../shared/machine-ref.js';
import { useCrewAction } from '../../crew/api.js';
import { Confirm } from '../../crew/common.js';
import { useOsActions } from '../os-context.js';
import { FromTheMac } from './FromTheMac.js';

type Mode = 'keep' | 'purge';

const CONFIRMS: Record<Mode, { title: string; why: string; actionLabel: string }> = {
	keep: {
		title: 'Uninstall crew?',
		why: 'crew and its server go; ~/.crew stays, so a reinstall picks up where you left off.',
		actionLabel: 'Uninstall',
	},
	purge: {
		title: 'Uninstall crew and delete ~/.crew?',
		why: "Every checkout crew made, its uncommitted work, and crew's config go with it. This cannot be undone.",
		actionLabel: 'Uninstall and delete',
	},
};

export const UninstallSettings = () => {
	const { isPhoneKey } = useOsActions();
	const action = useCrewAction(LOCAL_MACHINE);
	const [mode, setMode] = useState<Mode | null>(null);
	const [isGone, setIsGone] = useState(false);

	if (isPhoneKey) {
		return <FromTheMac what="Uninstalling" command="crew uninstall" />;
	}

	if (isGone) {
		return (
			<div className="os-item" role="status">
				<b>crew is uninstalled</b>
				<p>Its server is stopping, so this page stops answering. You can close it.</p>
			</div>
		);
	}

	if (mode) {
		const { title, why, actionLabel } = CONFIRMS[mode];

		return (
			<Confirm
				title={title}
				why={<p className="fail-why">{why}</p>}
				command={{ type: 'uninstall', mode, confirm: true }}
				machine={LOCAL_MACHINE}
				actionLabel={actionLabel}
				typed="uninstall"
				run={action.run}
				onCancel={() => setMode(null)}
				onDone={() => setIsGone(true)}
			/>
		);
	}

	return (
		<div className="os-item">
			<p>
				Stops every dev server and crew's server, and removes crew. Your settings and checkouts in
				~/.crew are kept unless you delete them too.
			</p>
			<div className="os-btns">
				<button type="button" className="btn sm danger" onClick={() => setMode('keep')}>
					Uninstall crew…
				</button>
				<button type="button" className="btn sm ghost" onClick={() => setMode('purge')}>
					Uninstall and delete everything…
				</button>
			</div>
		</div>
	);
};
