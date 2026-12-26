// A machine's addresses and the dev proxy, set with crew config set.
import { type FormEvent, useState } from 'react';
import { isOk, useCrew, useCrewAction } from '../../crew/api.js';
import { ResultLine } from '../../crew/common.js';
import {
	CONFIG_FIELDS,
	type ConfigField,
	type ConfigShow,
	describeTrust,
	isPortChanged,
	planConfigSave,
	showConfigValue,
} from '../../crew/settings.js';
import { AskCrewRows } from '../crew/AskCrewRows.js';
import { describeWhere } from '../crew/ask-crew.js';
import { PerMachine } from './PerMachine.js';

const Addresses = ({ machine }: { machine: string }) => {
	const config = useCrew<ConfigShow>(machine, { type: 'config_show' });
	const action = useCrewAction(machine);
	const [edits, setEdits] = useState<Partial<Record<keyof ConfigShow, string>>>({});
	const changed = planConfigSave(config.data, edits);

	const save = async (event: FormEvent) => {
		event.preventDefault();

		for (const command of changed) {
			if (!isOk(await action.run(command))) {
				return;
			}
		}

		setEdits({});
		config.refresh();
	};

	const input = (field: ConfigField) => (
		<label key={field.key} className="os-field">
			<span className="os-lbl">{field.label}</span>
			<input
				autoComplete="off"
				autoCapitalize="off"
				spellCheck={false}
				disabled={!config.data}
				placeholder={field.placeholder || undefined}
				value={edits[field.key] ?? showConfigValue(field, config.data)}
				onChange={(event) => setEdits({ ...edits, [field.key]: event.target.value })}
			/>
			{field.hint && <small className="c-dim">{field.hint}</small>}
		</label>
	);
	const ports = CONFIG_FIELDS.filter((field) => field.defaultPort !== undefined);

	return (
		<form className="os-item os-form" onSubmit={(event) => void save(event)}>
			{CONFIG_FIELDS.filter((field) => field.defaultPort === undefined).map(input)}
			{/* Rarely changed; one that was is not hidden. */}
			{config.data && (
				<details className="fold" open={isPortChanged(config.data)}>
					<summary>Ports</summary>
					<div className="fold-body">{ports.map(input)}</div>
				</details>
			)}
			<ResultLine reply={action.last ?? (isOk(config.reply) ? null : config.reply)} />
			<div className="os-btns">
				<button
					type="submit"
					className="btn sm primary"
					disabled={changed.length === 0 || action.isBusy}
				>
					Save
				</button>
			</div>
		</form>
	);
};

const ProxyStatus = ({ machine }: { machine: string }) => {
	const proxy = useCrew<{ listening?: boolean }>(machine, { type: 'proxy_status' });
	const action = useCrewAction(machine);
	const [trust, setTrust] = useState<string | null>(null);
	const isAnswering = proxy.data?.listening === true;
	const said = isAnswering
		? 'Answering'
		: proxy.data
			? 'Not running'
			: proxy.reply
				? 'Not read'
				: '…';

	return (
		<div className="os-item">
			<div className="os-row">
				<span className={`dot ${isAnswering ? 'good' : 'off'}`} />
				<b className="os-grow">Proxy</b>
				<span className={isAnswering ? 'tone-good' : 'tone-off'}>{said}</span>
			</div>
			<small className="c-dim">Gives every dev server a name other devices can open</small>
			<ResultLine reply={proxy.reply && !proxy.data ? proxy.reply : null} />
			{trust ? <p role="status">{trust}</p> : <ResultLine reply={action.last} />}
			<div className="os-btns">
				<button
					type="button"
					className="btn sm"
					disabled={action.isBusy}
					onClick={async () => {
						const reply = await action.run({ type: 'proxy_trust' });

						setTrust(isOk(reply) ? describeTrust(reply.json) : null);
					}}
				>
					Trust on other devices
				</button>
			</div>
		</div>
	);
};

export const NetworkSettings = () => (
	<PerMachine>
		{(machine, title) => (
			<div key={machine} className="os-stack">
				<Addresses machine={machine} />
				<ProxyStatus machine={machine} />
				<AskCrewRows
					asks={[`Let me open my dev servers${describeWhere(machine, title)} on my phone`]}
				/>
			</div>
		)}
	</PerMachine>
);
