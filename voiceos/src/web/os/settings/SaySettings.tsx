// What you can say: examples, each one tied to an action that exists (say-examples.ts).
import { ROOT_VOICE_KEYS } from '../root-ids.js';
import { useOsActions } from '../os-context.js';
import { useRootChip } from '../use-root-chip.js';
import { SAY_GROUPS } from './say-examples.js';

export const SaySettings = () => {
	const { canTalk } = useOsActions();
	const roots = useRootChip();

	return (
		<>
			{!canTalk && (
				<div className="os-item">
					<p>Talking to Voice OS needs its voice keys.</p>
					<div className="os-btns">
						<button type="button" className="btn sm" onClick={() => roots.run(ROOT_VOICE_KEYS)}>
							Add the voice keys
						</button>
					</div>
				</div>
			)}
			{SAY_GROUPS.map((group) => (
				<section key={group.head} className="os-group" aria-label={group.head}>
					<div className="os-lbl">{group.head}</div>
					{group.examples.map((example) => (
						<div key={example.says} className="os-item">
							<b className="os-said">“{example.says}”</b>
							<small className="c-dim">{example.does}</small>
						</div>
					))}
				</section>
			))}
		</>
	);
};
