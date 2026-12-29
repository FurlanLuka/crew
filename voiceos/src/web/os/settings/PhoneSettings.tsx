// Phone and tablet: a code made on request (its link holds a key, so it is on screen only once asked
// for), how it is reached, and every device with a key. On a phone itself: only which ones there are.
import { useState } from 'react';
import { QrCode } from '../../components/QrCode.js';
import { useNow } from '../../use-now.js';
import { useYourPhone, type YourPhone } from '../../use-your-phone.js';
import {
	describePhone,
	isRecentlyOpened,
	listTailscaleSteps,
	type PhoneRow,
	readPhoneName,
	type TailscaleStatus,
	TAILSCALE_DNS,
	VIA_LABELS,
} from '../../your-phone.js';
import { useOsActions } from '../os-context.js';
import { useNotifiedPhones } from '../../push/use-notifications.js';
import { NotificationsItem } from './NotificationsItem.js';

const Code = ({ phone }: { phone: YourPhone }) => {
	const { code, isBusy, trustLine } = phone;

	return (
		<div className="os-item">
			{code && (
				<div className="qr">
					<QrCode text={code.link} />
				</div>
			)}
			<p>
				{code
					? 'Scan it with the camera, then add the page to the home screen. It stays signed in.'
					: 'Make a code, scan it with the camera, and add the page to the home screen. It stays signed in.'}
			</p>
			{code && (
				<small className={code.via === 'local' ? 'c-crit' : 'c-dim'}>
					Reached at {code.address} · {VIA_LABELS[code.via]}
				</small>
			)}
			<div className="os-btns">
				<button
					type="button"
					className={`btn sm ${code ? '' : 'primary'}`}
					disabled={isBusy}
					onClick={() => void phone.newCode()}
				>
					{isBusy ? 'One moment…' : 'New code'}
				</button>
				{code?.via === 'proxy' && (
					<button type="button" className="btn sm ghost" onClick={() => void phone.trust()}>
						Trust crew's certificate…
					</button>
				)}
			</div>
			{trustLine && <small className="c-dim">{trustLine}</small>}
		</div>
	);
};

interface TailscaleItemProps {
	status: TailscaleStatus;
	isBusy: boolean;
	onServe: (isOn: boolean) => void;
}

const TailscaleItem = ({ status, isBusy, onServe }: TailscaleItemProps) => {
	const steps = listTailscaleSteps(status);
	const canServe = steps.every((step) => step.key === 'serve' || step.isDone);

	return (
		<div className="os-item" data-tailscale={status.serving ? 'on' : 'off'}>
			<div className="os-row">
				<span className={`dot ${status.serving ? 'good' : 'off'}`} />
				<b className="os-grow">Tailscale</b>
				{!status.serving && <span className="tone-off">Recommended</span>}
			</div>
			<small className="c-dim">
				{status.serving
					? 'Only your own devices can reach crew, from anywhere. The phone needs Tailscale signed in with the same account.'
					: 'Only your own devices can reach crew, from anywhere, with nothing to trust by hand.'}
			</small>
			{!status.serving &&
				steps
					.filter((step) => step.key !== 'serve')
					.map((step) => (
						<small key={step.key} data-step={step.key}>
							{step.isDone ? '✓' : '○'} {step.title}: {step.detail}{' '}
							{step.key === 'https' && !step.isDone && (
								<a href={TAILSCALE_DNS} target="_blank" rel="noopener noreferrer">
									Turn it on
								</a>
							)}
						</small>
					))}
			<div className="os-btns">
				<button
					type="button"
					className={`btn sm ${status.serving ? 'ghost' : ''}`}
					disabled={isBusy || (!status.serving && !canServe)}
					onClick={() => onServe(!status.serving)}
				>
					{status.serving ? 'Stop serving' : 'Set it up'}
				</button>
			</div>
		</div>
	);
};

interface PhoneItemProps {
	row: PhoneRow;
	now: number;
	isBusy: boolean;
	isNotified: boolean;
	// Left out on a phone: devices are revoked on This Mac.
	onRevoke?: () => void;
}

const PhoneItem = ({ row, now, isBusy, isNotified, onRevoke }: PhoneItemProps) => {
	const [isConfirming, setIsConfirming] = useState(false);
	const name = readPhoneName(row);

	return (
		<div className="os-item" data-phone={row.id}>
			<div className="os-row">
				<span className={`dot ${isRecentlyOpened(row, now) ? 'good' : 'off'}`} />
				<b className="os-grow">{name}</b>
				{onRevoke && !isConfirming && (
					<button
						type="button"
						className="btn sm ghost"
						aria-label={`Revoke ${name}`}
						disabled={isBusy}
						onClick={() => setIsConfirming(true)}
					>
						Revoke
					</button>
				)}
			</div>
			<small className="c-dim">
				{describePhone(row, now)}
				{isNotified && ' · notifications on'}
			</small>
			{onRevoke && isConfirming && (
				<>
					<p>Revoke {name}? It is signed out at once, and needs a new code to come back.</p>
					<div className="os-btns">
						<button
							type="button"
							className="btn sm danger"
							disabled={isBusy}
							onClick={() => {
								setIsConfirming(false);
								onRevoke();
							}}
						>
							Revoke
						</button>
						<button type="button" className="btn sm ghost" onClick={() => setIsConfirming(false)}>
							Keep it
						</button>
					</div>
				</>
			)}
		</div>
	);
};

export const PhoneSettings = () => {
	const { isPhoneKey } = useOsActions();
	const phone = useYourPhone(isPhoneKey);
	const notified = useNotifiedPhones(isPhoneKey);
	const now = useNow();

	return (
		<>
			{isPhoneKey ? (
				<>
					<NotificationsItem />
					<div className="os-item">
						<p>
							This device is signed in with its own key. New codes, Tailscale and revoking a device
							are done on the computer.
						</p>
					</div>
				</>
			) : (
				<Code phone={phone} />
			)}
			{phone.line && (
				<div className="os-item bad" role="alert">
					{phone.line}
				</div>
			)}
			{phone.phones.map((each) => (
				<PhoneItem
					key={each.id}
					row={each}
					now={now}
					isBusy={phone.isBusy}
					isNotified={notified.includes(each.id)}
					{...(isPhoneKey ? {} : { onRevoke: () => void phone.revoke(each.id) })}
				/>
			))}
			{phone.tailscale && (
				<TailscaleItem
					status={phone.tailscale}
					isBusy={phone.isBusy}
					onServe={(isOn) => void phone.setServing(isOn)}
				/>
			)}
		</>
	);
};
