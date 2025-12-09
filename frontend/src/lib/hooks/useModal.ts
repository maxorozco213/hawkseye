import { useCallback, useEffect, useRef, useState } from 'react';

export function useModal() {
	const [isOpen, setIsOpen] = useState(false);
	const [isVisible, setIsVisible] = useState(false);
	const firstFieldRef = useRef<HTMLElement | null>(null);
	const triggerRef = useRef<HTMLElement | null>(null);

	const openModal = useCallback(() => {
		setIsOpen(true);
		requestAnimationFrame(() => {
			setIsVisible(true);
			firstFieldRef.current?.focus();
		});
	}, []);

	const closeModal = useCallback(() => {
		setIsVisible(false);
		setTimeout(() => {
			setIsOpen(false);
			triggerRef.current?.focus();
		}, 200);
	}, []);

	useEffect(() => {
		if (!isOpen) return;

		const handleEscape = (event: KeyboardEvent) => {
			if (event.key === 'Escape') {
				closeModal();
			}
		};

		window.addEventListener('keydown', handleEscape);
		return () => window.removeEventListener('keydown', handleEscape);
	}, [isOpen, closeModal]);

	return {
		isOpen,
		isVisible,
		openModal,
		closeModal,
		firstFieldRef,
		triggerRef,
	};
}

