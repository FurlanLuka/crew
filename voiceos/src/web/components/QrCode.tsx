import { toQrPath } from '../your-phone.js';

export const QrCode = ({ text }: { text: string }) => {
	const { size, path } = toQrPath(text);

	return (
		<svg
			viewBox={`-2 -2 ${size + 4} ${size + 4}`}
			shapeRendering="crispEdges"
			role="img"
			aria-label="QR code of the phone's link"
		>
			<path d={path} fill="#000" />
		</svg>
	);
};
