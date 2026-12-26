// Settings as the big card: a list like Sessions, each row opening its card beside.
import { describeDiscordTarget } from '../../discord-status.js';
import { useDiscord } from '../../use-discord.js';
import { usePhoneCount } from '../../use-your-phone.js';
import { TOOL } from '../../../shared/os-tools.js';
import { useOsActions, useOverview, usePane } from '../os-context.js';
import { OsRow } from '../OsRow.js';
import { describeUsage } from '../status.js';
import { useUpdateState } from './use-update-state.js';
import { useResource } from '../use-os.js';
import { VoiceBar } from '../VoiceBar.js';
import {
	describeMachines,
	describePhones,
	describeUpdates,
	describeVoice,
	type RowLook,
	SECTION_HEADS,
	SECTIONS,
	type SectionId,
} from './sections.js';

// Crew's own pages, first in their group: each takes the big card, where a setting opens beside.
const PAGES = [
	{
		id: 'workstreams',
		title: 'Workstreams',
		sub: 'Your repos checked out to work in, and their dev servers',
	},
	{ id: 'repos', title: 'Repos', sub: 'How each one installs and runs' },
];

export const SettingsCard = () => {
	const { machines } = useOverview();
	const { missingKeys, isPhoneKey } = useOsActions();
	const { run, side, sideArgs, title, subtitle } = usePane();
	const discord = useDiscord();
	const update = useUpdateState();
	const phoneCount = usePhoneCount();
	const usage = describeUsage(useResource({ kind: 'status' })?.data?.usage);

	// The rows with a state of their own; any other says what it is for.
	const looks: Partial<Record<SectionId, RowLook>> = {
		phone: describePhones(phoneCount),
		voice: describeVoice(missingKeys),
		say: { sub: 'Examples' },
		machines: describeMachines(machines),
		updates: describeUpdates(update),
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
					<p className="os-sub">{subtitle}</p>
				</div>
			</div>
			<div className="os-list">
				{SECTION_HEADS.map((head) => (
					<section key={head} className="os-group" aria-label={head}>
						<div className="os-lbl">{head}</div>
						{head === 'Workspace' &&
							PAGES.map((page) => {
								const open = () => run(page.id);

								return (
									<OsRow
										key={page.id}
										{...page}
										isOn={false}
										onPress={open}
										button={{ label: 'Open', press: open, isRow: true }}
									/>
								);
							})}
						{SECTIONS.filter((section) => section.head === head).map((section) => {
							const open = () => run(`open:${section.id}`);

							return (
								<OsRow
									key={section.id}
									id={section.id}
									title={section.title}
									{...(looks[section.id] ?? { sub: section.sub })}
									isOn={side === TOOL.settingsSection && sideArgs.section === section.id}
									onPress={open}
									button={{ label: 'Open', press: open, isRow: true }}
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
