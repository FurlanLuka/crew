// A sheet over the page: a real modal, so Esc closes it and the page's own Esc and Space leave it
// alone. The New task and New tool forms are its children.
import type { FormEvent, ReactNode } from 'react';

interface SheetProps {
	title: string;
	lead?: string;
	onSubmit: () => void;
	onClose: () => void;
	children: ReactNode;
}

export const Sheet = ({ title, lead, onSubmit, onClose, children }: SheetProps) => (
	<dialog
		className="nsd ws-sheet"
		aria-label={title}
		ref={(dialog) => {
			if (dialog && !dialog.open) {
				dialog.showModal();
			}
		}}
		onClose={onClose}
	>
		<form
			onSubmit={(event: FormEvent) => {
				event.preventDefault();
				onSubmit();
			}}
		>
			<div className="nsd-head">
				<h2>{title}</h2>
				{lead && <p>{lead}</p>}
			</div>
			{children}
		</form>
	</dialog>
);
