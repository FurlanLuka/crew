// The big card while there is nothing to show yet, or what could not be read.
export const LoadingCard = ({
	text = 'Loading…',
	isError = false,
}: {
	text?: string;
	isError?: boolean;
}) => (
	<section
		className="os-card os-main"
		aria-label={isError ? 'Not read' : 'Loading'}
		aria-busy={!isError}
	>
		<div className={`os-empty ${isError ? 'c-crit' : ''}`} role={isError ? 'alert' : 'status'}>
			{text}
		</div>
	</section>
);
