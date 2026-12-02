// The cockpit's other machines, wired: their links, a dev watch per machine, the one worktree list,
// and machines.json kept in step with the state (crew writes it; this reads it back).

import { randomUUID } from 'node:crypto';
import { watch } from 'node:fs';
import { join } from 'node:path';
import type { CrewAdapter, CrewRunner } from '../crew/adapter.js';
import { readCrewReason } from '../crew/reason.js';
import { DevWatch, type DevSay } from '../dev/watch.js';
import { createLogger } from '../log.js';
import { storeMediaBytes } from '../sessions/media.js';
import { readAttachmentBytes, writeChunk } from '../sessions/attachments.js';
import type { SessionManager } from '../sessions/manager.js';
import { createSetupWorktree } from '../sessions/setup-session.js';
import { isMachineReachable, toMachineConfigs } from '../shared/machines.js';
import { LOCAL_MACHINE, machineOf, toLocalRef } from '../shared/machine-ref.js';
import type { State } from '../shared/protocol.js';
import type { MachineChange } from '../state/reducer.js';
import type { Store } from '../state/store.js';
import { VERSION } from '../version.js';
import { createRemoteDevCrew } from './dev-crew.js';
import type { OpenTransport } from './link.js';
import { MachineLinks } from './links.js';
import { readMachinesFile, readMainId, sameMachines } from './machines-file.js';
import { openSshTransport, updateRemoteCrew, type UpdateRemote } from './ssh.js';
import { type SecretCopy, writeSecretSafely } from '../sessions/secrets.js';

const log = createLogger('remote');

export interface CockpitMachinesOptions {
	store: Store;
	voiceDir: string;
	home: string;
	mediaDir: string;
	attachmentsDir: string;
	// Where secret copies for this machine's sessions are kept.
	secretsDir: string;
	crew: CrewAdapter;
	runCrew: CrewRunner;
	manager: SessionManager;
	say: (text: string) => void;
	sayLine: DevSay;
	// A machine's status changed: crew server machines ls reads it from the recorded state.
	onStatusesChanged: () => void;
	// How a machine is reached, and updated; SSH unless a test says otherwise.
	open?: OpenTransport;
	updateRemote?: UpdateRemote;
}

// Each machine's status as recorded for crew server machines ls.
export const readMachineStatuses = (
	state: State,
): Record<string, { status: string; detail: string | null }> =>
	Object.fromEntries(
		Object.values(state.machines).map((machine) => [
			machine.id,
			{ status: machine.status, detail: machine.detail },
		]),
	);

// crew server machines is the one writer of machines.json, under its lock. Pure.
export const toMachinesArgs = (change: MachineChange): string[] => {
	switch (change.kind) {
		case 'add':
			return ['voice', 'machines', 'add', change.host, `--name=${change.name}`];
		case 'rename':
			return ['voice', 'machines', 'rename', change.id, change.name];
		case 'remove':
			return ['voice', 'machines', 'rm', change.id];
	}
};

export const connectMachines = (options: CockpitMachinesOptions) => {
	const { store } = options;
	const machinesFile = join(options.voiceDir, 'machines.json');
	const devWatches = new Map<string, DevWatch>([
		[LOCAL_MACHINE, new DevWatch({ store, crew: options.crew, say: options.sayLine })],
	]);

	// A secret the developer allowed, read on any machine, for an asker on any machine: written here
	// for a session here, sent down its link otherwise. It never enters the state, and only a copy the
	// developer allowed, coming from the machine of the session it was asked from, is taken.
	const deliverSecret = (copy: SecretCopy): void => {
		const request = store.state.peerRequests.find(
			(pending) =>
				pending.id === copy.id &&
				pending.kind === 'secret' &&
				pending.from === copy.toRef &&
				machineOf(pending.to) === (copy.source ?? null),
		);

		if (!request) {
			log.warn('secret dropped: nothing allowed it', {
				id: copy.id,
				source: copy.source ?? 'here',
			});

			return;
		}

		const machine = machineOf(copy.toRef);
		const failed = (reason: string) =>
			store.dispatch({
				type: 'secret_transferred',
				ref: copy.toRef,
				id: copy.id,
				path: null,
				reason,
			});

		if (!machine) {
			const path = writeSecretSafely(
				{
					dir: options.secretsDir,
					ref: copy.toRef,
					id: copy.id,
					name: copy.name,
					bytes: copy.bytes,
				},
				(error) => log.warn('secret not written', { id: copy.id, error: String(error) }),
			);

			if (path) {
				store.dispatch({ type: 'secret_transferred', ref: copy.toRef, id: copy.id, path });
			} else {
				failed('it could not be stored');
			}

			return;
		}

		if (!links.get(machine)?.sendSecret({ ...copy, toRef: toLocalRef(copy.toRef) })) {
			failed('its machine is out of reach');
		}
	};

	const links = new MachineLinks({
		version: VERSION,
		mainId: readMainId(join(options.voiceDir, 'main-id')),
		runId: randomUUID(),
		open: options.open ?? openSshTransport,
		updateRemote: options.updateRemote ?? updateRemoteCrew,
		setup: createSetupWorktree(options.home),
		getState: () => store.state,
		dispatch: (input) => store.dispatch(input),
		storeMedia: (name, bytes) => storeMediaBytes({ name, bytes, dir: options.mediaDir }),
		readAttachment: (id) => readAttachmentBytes(options.attachmentsDir, id),
		writeAttachmentChunk: (chunk) => {
			if (writeChunk({ dir: options.attachmentsDir, ...chunk }) === 'refused') {
				log.warn('handed-over file refused', { id: chunk.id });
			}
		},
		receiveSecret: deliverSecret,
		say: options.say,
		runLocalCrew: options.runCrew,
		handleLocal: options.manager.handle,
		onLinkStarted: (link) => {
			devWatches.set(
				link.id,
				new DevWatch({
					store,
					crew: createRemoteDevCrew(link.id, link.runCrew),
					say: options.sayLine,
					isMine: (ref) => machineOf(ref) === link.id,
					isAvailable: () => isMachineReachable(store.state, link.id),
				}),
			);
		},
		onLinkStopped: (id) => devWatches.delete(id),
	});

	const loadMachines = (): void => {
		const configs = readMachinesFile(machinesFile);

		if (!sameMachines(configs, toMachineConfigs(store.state))) {
			log.info('machines loaded', { count: configs.length });
			store.dispatch({ type: 'machines', machines: configs });
		}
	};

	const saveChange = async (change: MachineChange): Promise<void> => {
		const args = toMachinesArgs(change);
		const result = await options.runCrew(args).catch((error: unknown) => ({
			code: -1,
			stdout: '',
			stderr: String(error),
		}));

		if (result.code !== 0) {
			const reason = readCrewReason(result.stderr, result.code);

			log.error('machines not saved', { change: change.kind, reason });
			options.say(`That change to your machines was not saved: ${reason}.`);
		} else {
			log.info('machines saved', { change: change.kind });
		}

		// The file is the truth: a failed change is undone, a saved one confirmed.
		loadMachines();
	};

	const refreshWorktrees = async (): Promise<void> => {
		try {
			links.setLocalWorktrees(await options.crew.listWorktrees());
		} catch (error) {
			log.warn('worktree refresh failed', { error: String(error) });
			// The last list stands (the setup session alone before any list came).
			links.setLocalWorktrees(null);
		}
	};

	store.onEffect(links.route);
	store.onEffect((effect) => {
		if (effect.type === 'machines_changed') {
			return saveChange(effect.change);
		}

		if (effect.type === 'refresh_worktrees') {
			return refreshWorktrees();
		}

		for (const devWatch of devWatches.values()) {
			void devWatch.handle(effect);
		}
	});

	// Links start, stop and rename as the machines in the state do.
	let recordedStatuses = '';

	store.subscribe((_stamped, state) => {
		queueMicrotask(() => links.sync());

		const statuses = JSON.stringify(readMachineStatuses(state));

		if (statuses !== recordedStatuses) {
			recordedStatuses = statuses;
			options.onStatusesChanged();
		}
	});

	loadMachines();

	try {
		watch(options.voiceDir, (_event, file) => {
			if (file === 'machines.json') {
				loadMachines();
			}
		});
	} catch (error) {
		log.warn('machines file not watched; read on each poll', { error: String(error) });
	}

	return {
		loadMachines,
		refreshWorktrees,
		monitorDevServers: async (): Promise<void> => {
			await Promise.all([...devWatches.values()].map((devWatch) => devWatch.monitor()));
		},
		// Set up runs its commands on another machine through that machine's link.
		getLink: (id: string) => links.get(id),
		deliverSecret,
		stop: () => links.stopAll(),
	};
};
