// The Voice OS tab's hooks over its client: a read by key (kept fresh while shown), the stream's
// status, and the client itself for actions.
import { createContext, useContext, useEffect, useSyncExternalStore } from 'react';
import type { Entry, ResourceData, ResourceKey } from './cache.js';
import { keyId } from './cache.js';
import type { OsClient } from './client.js';
import type { ConnectionStatus } from './connection.js';

export const OsClientContext = createContext<OsClient | null>(null);

export const useOsClient = (): OsClient => {
	const client = useContext(OsClientContext);

	if (!client) {
		throw new Error('useOsClient outside the Voice OS tab');
	}

	return client;
};

// null key: nothing to read yet (no session on screen).
export const useResource = <K extends ResourceKey>(
	key: K | null,
): Entry<ResourceData[K['kind']]> | undefined => {
	const client = useOsClient();
	const id = key ? keyId(key) : null;

	useEffect(() => {
		if (!key) {
			return;
		}

		return client.want(key);
		// The key's id is its identity: a new object for the same resource is the same want.
	}, [client, id]);

	return useSyncExternalStore(client.subscribe, () =>
		key ? (client.readEntry(key) as Entry<ResourceData[K['kind']]> | undefined) : undefined,
	);
};

export const useConnectionStatus = (): ConnectionStatus => {
	const client = useOsClient();

	return useSyncExternalStore(client.subscribe, client.readStatus);
};
