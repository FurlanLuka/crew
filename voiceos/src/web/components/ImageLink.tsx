// An image in a stream: a click opens it large over the page, never away from it. Still a link, so a
// modified or middle click opens a tab of its own, as anywhere.
import { type MouseEvent, type ReactNode, useState } from 'react';

interface ImageLinkProps {
	src: string;
	alt: string;
	className: string;
	title?: string;
	children: ReactNode;
}

const isPlainClick = (event: MouseEvent): boolean =>
	event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

export const ImageLink = ({ src, alt, className, title, children }: ImageLinkProps) => {
	const [isOpen, setIsOpen] = useState(false);

	return (
		<>
			<a
				className={className}
				href={src}
				target="_blank"
				rel="noopener noreferrer"
				title={title}
				aria-haspopup="dialog"
				onClick={(event) => {
					if (isPlainClick(event)) {
						event.preventDefault();
						setIsOpen(true);
					}
				}}
			>
				{children}
			</a>
			{isOpen && <ImageDialog src={src} alt={alt} onClose={() => setIsOpen(false)} />}
		</>
	);
};

interface ImageDialogProps {
	src: string;
	alt: string;
	onClose: () => void;
}

const ImageDialog = ({ src, alt, onClose }: ImageDialogProps) => {
	const [isFullSize, setIsFullSize] = useState(false);

	return (
		<dialog
			className="image-dialog"
			aria-label={alt}
			ref={(dialog) => {
				if (dialog && !dialog.open) {
					dialog.showModal();
				}
			}}
			onClose={onClose}
			// The page's own keys (Esc closing a card, ⌘Z) wait while it is up; its own Esc still closes it.
			onKeyDown={(event) => event.stopPropagation()}
			onClick={(event) => {
				if (event.target === event.currentTarget) {
					onClose();
				}
			}}
		>
			<button type="button" className="image-close" aria-label="Close the image" onClick={onClose}>
				✕
			</button>
			<button
				type="button"
				className={`image-view ${isFullSize ? 'full' : ''}`}
				aria-label={isFullSize ? 'Fit to the screen' : 'Show at full size'}
				onClick={() => setIsFullSize(!isFullSize)}
			>
				<img src={src} alt={alt} />
			</button>
		</dialog>
	);
};
