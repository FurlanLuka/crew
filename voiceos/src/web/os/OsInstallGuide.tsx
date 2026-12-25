// A phone's link opened in the browser: how to save it to the home screen, before the tab opens. The
// address still holds the key while this shows, so what is saved opens signed in; the tab writes its own
// address only after it. iPhone and iPad have no install prompt, so they get the two steps; a browser
// that offers one gets a real Install button.
import {
	forgetInstallPrompt,
	useInstallPrompt,
	writeInstallDismissed,
} from '../components/phone/InstallGuide.js';
import { AddBoxIcon, ShareIcon } from '../components/phone/phone-icons.js';
import { readPlatform } from '../phone.js';

interface OsInstallGuideProps {
	onDismiss: () => void;
}

const TITLE = 'Save Voice OS to your home screen';

export const OsInstallGuide = ({ onDismiss }: OsInstallGuideProps) => {
	const prompt = useInstallPrompt();
	const isIos = readPlatform(navigator.userAgent, navigator.maxTouchPoints) === 'ios';

	const dismiss = () => {
		writeInstallDismissed();
		onDismiss();
	};

	const install = async () => {
		if (!prompt) {
			return;
		}

		await prompt.prompt();
		const choice = await prompt.userChoice;

		forgetInstallPrompt();

		if (choice.outcome === 'accepted') {
			dismiss();
		}
	};

	return (
		<section className="os os-inst" aria-label={TITLE}>
			<div className="ic" aria-hidden="true">
				C
			</div>
			<h1>{TITLE}</h1>
			<p>It opens like an app, full screen, and stays signed in.</p>
			{isIos ? (
				<ol>
					<li>
						<span className="ico">
							<ShareIcon />
						</span>
						<span>
							Tap <b>Share</b> in Safari
						</span>
					</li>
					<li>
						<span className="ico">
							<AddBoxIcon />
						</span>
						<span>
							Choose <b>Add to Home Screen</b>
						</span>
					</li>
				</ol>
			) : prompt ? (
				<button type="button" className="btn primary" onClick={() => void install()}>
					Install
				</button>
			) : (
				<ol>
					<li>
						<span>
							Open the browser's menu <b>⋮</b>
						</span>
					</li>
					<li>
						<span className="ico">
							<AddBoxIcon />
						</span>
						<span>
							Choose <b>Add to home screen</b>
						</span>
					</li>
				</ol>
			)}
			<button type="button" className="alt" onClick={dismiss}>
				Keep using it in {isIos ? 'Safari' : 'the browser'}
			</button>
		</section>
	);
};
