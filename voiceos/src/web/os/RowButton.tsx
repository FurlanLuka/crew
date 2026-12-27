// A row that opens something: its title over a line about it.
interface RowButtonProps {
	title: string;
	sub: string;
	dot?: 'needs' | 'good' | 'running';
	// Its line is a name or an address.
	isMono?: boolean;
	className?: string;
	onPress: () => void;
}

export const RowButton = ({
	title,
	sub,
	dot,
	isMono = false,
	className = '',
	onPress,
}: RowButtonProps) => (
	<button type="button" className={`os-row-btn ${className}`.trim()} onClick={onPress}>
		{dot && <span className={`dot ${dot}`} />}
		<span className="os-row-text">
			<b>{title}</b>
			<small className={isMono ? 'os-mono' : undefined}>{sub}</small>
		</span>
		<span className="c-dim">›</span>
	</button>
);
