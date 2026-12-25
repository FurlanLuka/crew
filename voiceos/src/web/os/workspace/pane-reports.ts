import { MAX_REPORTED_PANES, type ReportedPane } from '../../../shared/os-protocol.js';

type Described = ReportedPane['result'];

/**
 * Which self-fetching panes have news for the server, and what it was last told about each. A pane stays due
 * until its description was actually sent, so a flush lost to a closed socket is made up by the next one.
 */
export class PaneReports {
	/** Result id → the pane showing it */
	private readonly due = new Map<string, string>();
	/** Result id → the description the server has, as JSON */
	private readonly told = new Map<string, string>();

	get hasDue(): boolean {
		return this.due.size > 0;
	}

	/** What the server got from the tool's own load: a report that describes the same is not news. */
	seed(resultId: string, result: Described): void {
		this.told.set(resultId, JSON.stringify(result));
	}

	mark(paneId: string, resultId: string): void {
		this.due.set(resultId, paneId);
	}

	/**
	 * The due panes whose description changed, up to what one message carries. They stay due until `sent`; one
	 * that can't be described, or reads the same as the server has it, is no longer due.
	 */
	collect(describe: (resultId: string) => Described | null): ReportedPane[] {
		const out: ReportedPane[] = [];

		for (const [resultId, paneId] of this.due) {
			const result = describe(resultId);

			if (!result || JSON.stringify(result) === this.told.get(resultId)) {
				this.due.delete(resultId);
				continue;
			}

			// The rest stay due for the next message
			if (out.length < MAX_REPORTED_PANES) {
				out.push({ paneId, resultId, result });
			}
		}

		return out;
	}

	sent(reports: ReportedPane[]): void {
		for (const { resultId, result } of reports) {
			this.told.set(resultId, JSON.stringify(result));
			this.due.delete(resultId);
		}
	}

	/** A new session: nothing is due and the server has been told nothing. */
	clear(): void {
		this.due.clear();
		this.told.clear();
	}

	/** Results the server let go of have nothing left to report. */
	retain(resultIds: string[]): void {
		const keep = new Set(resultIds);

		for (const map of [this.due, this.told]) {
			for (const id of map.keys()) {
				if (!keep.has(id)) {
					map.delete(id);
				}
			}
		}
	}
}
