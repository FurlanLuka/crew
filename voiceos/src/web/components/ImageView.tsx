// An image in the stream: a tap opens it over the page, with an ✕ to close it. Never a link: an app
// saved to a home screen has no tabs and no back button, so a page holding only the image was a
// dead end there.
import { type ReactNode, useState } from 'react';
import { CloseIcon } from './phone/phone-icons.js';

interface ImageDialogProps {
	src: string;
	alt: string;
	onClose: () => void;
}

// A real modal, like the sub-agent's: Esc closes it and leaves the page where it was.
const ImageDialog = ({ src, alt, onClose }: ImageDialogProps) => {
	const [isFullSize, setIsFullSize] = useState(false);

	return (
		<dialog
			className="image-view"
			aria-label={alt}
			ref={(dialog) => {
				if (dialog && !dialog.open) {
					dialog.showModal();
				}
			}}
			onClose={onClose}
			// The page's own keys (Esc closing a card, ⌘Z) wait while it is up; its own Esc still closes it.
			onKeyDown={(event) => event.stopPropagation()}
		>
			<button type="button" className="image-view-x" aria-label="Close" onClick={onClose}>
				<CloseIcon />
			</button>
			{/* Beside the image is a way out too; the image itself goes between fitted and full size. */}
			<div className="image-view-scrim" aria-hidden="true" onClick={onClose} />
			<div className={`image-view-stage ${isFullSize ? 'full' : ''}`}>
				<button
					type="button"
					aria-label={isFullSize ? 'Fit to the screen' : 'Show at full size'}
					onClick={() => setIsFullSize((isFull) => !isFull)}
				>
					<img src={src} alt={alt} />
				</button>
			</div>
		</dialog>
	);
};

interface ImageButtonProps {
	src: string;
	alt: string;
	className: string;
	title?: string;
	children: ReactNode;
}

export const ImageButton = ({ src, alt, className, title, children }: ImageButtonProps) => {
	const [isOpen, setIsOpen] = useState(false);

	return (
		<>
			<button
				type="button"
				className={`image-open ${className}`}
				aria-haspopup="dialog"
				title={title}
				onClick={() => setIsOpen(true)}
			>
				{children}
			</button>
			{isOpen && <ImageDialog src={src} alt={alt} onClose={() => setIsOpen(false)} />}
		</>
	);
};
