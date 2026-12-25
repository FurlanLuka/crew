// Discord: where a session's messages and images go when asked, and turning it off.
import { useState } from 'react';
import { describeDiscordTarget } from '../../discord-status.js';
import { useDiscord, useDiscordChannels } from '../../use-discord.js';

const Channel = () => {
	const { options, chosen, isSaving, line, choose } = useDiscordChannels();

	return (
		<div className="os-item">
			<label className="os-field">
				<span className="os-lbl">Messages go to</span>
				<select
					value={chosen}
					disabled={isSaving}
					onChange={(event) => void choose(event.target.value)}
				>
					{options.map((option) => (
						<option key={option.value} value={option.value}>
							{option.label}
						</option>
					))}
				</select>
			</label>
			{line && (
				<small className="c-dim" role="status">
					{line}
				</small>
			)}
		</div>
	);
};

export const DiscordSettings = () => {
	const { status, view, line, refresh, turnOff } = useDiscord();
	const [isConfirming, setIsConfirming] = useState(false);
	const said = line && (
		<small className="c-dim os-foot-note" role="status">
			{line}
		</small>
	);

	switch (view.kind) {
		case 'loading':
			return <div className="os-item c-dim">Checking…</div>;
		case 'error':
			return (
				<div className="os-item bad" role="alert">
					<span>{view.line}</span>
					<div className="os-btns">
						<button type="button" className="btn sm" onClick={refresh}>
							Try again
						</button>
					</div>
				</div>
			);
		case 'off':
			return (
				<>
					<div className="os-item">
						<b>Not set up</b>
						<p>
							Make a private Discord server, create a bot in Discord's developer portal, and invite
							it with View Channel, Send Messages and Attach Files. Then run this in a terminal and
							paste its token:
						</p>
						<small className="os-mono">crew server discord setup</small>
					</div>
					{said}
				</>
			);
		case 'on':
			return (
				<>
					<div className="os-item">
						<div className="os-row">
							<span className="dot good" />
							<b className="os-grow">On</b>
						</div>
						<small className="c-dim">Posts to {describeDiscordTarget(status)}</small>
						{isConfirming ? (
							<>
								<p>Turn Discord off? The bot's token is removed.</p>
								<div className="os-btns">
									<button
										type="button"
										className="btn sm danger"
										onClick={() => void turnOff().then(() => setIsConfirming(false))}
									>
										Turn off
									</button>
									<button
										type="button"
										className="btn sm ghost"
										onClick={() => setIsConfirming(false)}
									>
										Keep it
									</button>
								</div>
							</>
						) : (
							<div className="os-btns">
								<button
									type="button"
									className="btn sm ghost"
									onClick={() => setIsConfirming(true)}
								>
									Turn off
								</button>
							</div>
						)}
					</div>
					<Channel />
					{said}
				</>
			);
	}
};
