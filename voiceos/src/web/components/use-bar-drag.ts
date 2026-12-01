// Dragging in the top bar: a tab to another place. The carried tab dims; a line shows where it
// lands.
import { type DragEvent, useState } from 'react';
import type { Dispatch } from '../types.js';
import {
	type BarItem,
	type DropZone,
	readDropTarget,
	readDropZone,
	readItemKey,
} from './bar-moves.js';

// Its own type, so a tab dropped on the text box never pastes its ref there.
const DRAG_TYPE = 'application/x-voiceos-ref';

interface UseBarDragParams {
	items: BarItem[];
	dispatch: Dispatch;
}

export interface BarDragProps {
	draggable: boolean;
	onDragStart: (event: DragEvent<HTMLElement>) => void;
	onDragOver: (event: DragEvent<HTMLElement>) => void;
	onDrop: (event: DragEvent<HTMLElement>) => void;
	onDragEnd: () => void;
}

export interface BarDrag {
	propsFor: (item: BarItem) => BarDragProps;
	classFor: (item: BarItem) => string;
	onNavDragLeave: (event: DragEvent<HTMLElement>) => void;
}

export const useBarDrag = ({ items, dispatch }: UseBarDragParams): BarDrag => {
	const [dragged, setDragged] = useState<string | null>(null);
	const [drop, setDrop] = useState<{ key: string; zone: DropZone } | null>(null);

	const draggedItem = items.find((item) => readItemKey(item) === dragged) ?? null;

	const endDrag = () => {
		setDragged(null);
		setDrop(null);
	};

	const land = (target: BarItem, zone: DropZone) => {
		if (!draggedItem) {
			return;
		}

		const before = readDropTarget(items, readItemKey(draggedItem), readItemKey(target), zone);

		dispatch({ type: 'move_active', ref: draggedItem.ref, before });
	};

	const propsFor = (item: BarItem): BarDragProps => {
		const key = readItemKey(item);

		return {
			draggable: true,
			onDragStart: (event) => {
				event.dataTransfer.effectAllowed = 'move';
				event.dataTransfer.setData(DRAG_TYPE, key);
				setDragged(key);
			},
			onDragOver: (event) => {
				if (!draggedItem) {
					return;
				}

				// Back over itself nothing would move: no line promises otherwise.
				if (dragged === key) {
					setDrop(null);

					return;
				}

				event.preventDefault();
				const rect = event.currentTarget.getBoundingClientRect();
				const zone = readDropZone(event.clientX - rect.left, rect.width);

				if (drop?.key !== key || drop.zone !== zone) {
					setDrop({ key, zone });
				}
			},
			onDrop: (event) => {
				event.preventDefault();

				if (drop?.key === key) {
					land(item, drop.zone);
				}

				endDrag();
			},
			onDragEnd: endDrag,
		};
	};

	const classFor = (item: BarItem): string => {
		const key = readItemKey(item);

		return [dragged === key ? 'dragging' : '', drop?.key === key ? `drop-${drop.zone}` : '']
			.filter(Boolean)
			.join(' ');
	};

	// Leaving the bar altogether drops the promise of a landing.
	const onNavDragLeave = (event: DragEvent<HTMLElement>) => {
		if (
			!(event.relatedTarget instanceof Node) ||
			!event.currentTarget.contains(event.relatedTarget)
		) {
			setDrop(null);
		}
	};

	return { propsFor, classFor, onNavDragLeave };
};
