// Settings as the big card: a list like Sessions, each row opening its card beside.
import { describeDiscordTarget } from '../../discord-status.js';
import { useDiscord } from '../../use-discord.js';
import { usePhoneCount } from '../../use-your-phone.js';
import { TOOL } from '../../../shared/os-tools.js';
import { SETUP_PATH } from '../nav.js';
import { useOsActions, useOverview, usePane } from '../os-context.js';
import { OsRow } from '../OsRow.js';
import { describeUsage } from '../status.js';
import { useResource } from '../use-os.js';
import { VoiceBar } from '../VoiceBar.js';
import {
	describeMachines,
	describePhones,
	describeVoice,
	OPENING_NAMES,
	type RowLook,
	SECTIONS,
	type SectionId,
} from './sections.js';
import { useOpening } from './opening-choice.js';

const HEADS = ['Voice OS', 'crew'] as const;

export const SettingsCard = () => {
	const { machines } = useOverview();
	const { missingKeys, isPhoneKey } = useOsActions();
	const { run, side, sideArgs, title } = usePane();
	const discord = useDiscord();
	const phoneCount = usePhoneCount();
	const opening = useOpening();
	const usage = describeUsage(useResource({ kind: 'status' })?.data?.usage);

	const looks: Record<SectionId, RowLook> = {
		phone: describePhones(phoneCount),
		voice: describeVoice(missingKeys),
		say: { sub: 'Examples' },
		opening: { sub: 'What you see first', state: OPENING_NAMES[opening] },
		machines: describeMachines(machines),
		discord:
			discord.view.kind === 'on'
				? {
						sub: `Messages and images go to ${describeDiscordTarget(discord.status)}`,
						tone: 'good',
						state: 'On',
					}
				: { sub: 'Messages and images from your sessions' },
	};

	return (
		<section className="os-card os-main os-screen" aria-label={title}>
			<div className="os-card-head">
				<div className="os-head-text">
					<h2>{title}</h2>
					<p className="os-sub">
						Repos, dev servers and updates are in <a href={SETUP_PATH}>Set up</a>
					</p>
				</div>
			</div>
			<div className="os-list">
				{HEADS.map((head) => (
					<section key={head} className="os-group" aria-label={head}>
						<div className="os-lbl">{head}</div>
						{SECTIONS.filter((section) => section.head === head).map((section) => {
							const open = () => run(`open:${section.id}`);

							return (
								<OsRow
									key={section.id}
									id={section.id}
									title={section.title}
									{...looks[section.id]}
									isOn={side === TOOL.settingsSection && sideArgs.section === section.id}
									onPress={open}
									button={{ label: 'Open', press: open }}
								/>
							);
						})}
					</section>
				))}
				{usage && (
					<p className="os-foot-note c-dim">
						{machines.length > 0 ? "This Mac's Claude usage" : 'Claude usage'}: {usage}
					</p>
				)}
			</div>
			<VoiceBar hint={`Say “${isPhoneKey ? 'what can I say' : 'show the code for my phone'}”`} />
		</section>
	);
};
