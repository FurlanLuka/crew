// What a phone can't do: crew's server refuses it there, so its card says where it is done.
export const FromTheMac = ({ what, command }: { what: string; command: string }) => (
	<div className="os-item">
		<p>{what} is done from the Mac crew runs on, on this page or in a terminal:</p>
		<small className="os-mono">{command}</small>
	</div>
);
