import { useEffect, useRef } from 'react';
import { useModal } from '../lib/hooks/useModal';
import { AlbumModal } from '../pages/albums/components/AlbumModal';
import { AlbumsList } from '../pages/albums/components/AlbumsList';
import { UploadForm } from './UploadForm';

interface Album {
	id: string;
	data: {
		title: string;
		date: Date;
		description?: string;
	};
}

interface DashboardContentProps {
	albums: Album[];
}

export function DashboardContent({ albums }: DashboardContentProps) {
	const { isOpen, isVisible, openModal, closeModal, firstFieldRef, triggerRef } =
		useModal();
	const createButtonRef = useRef<HTMLButtonElement>(null);

	// Set trigger ref when component mounts
	useEffect(() => {
		if (createButtonRef.current) {
			triggerRef.current = createButtonRef.current;
		}
	}, [triggerRef]);

	const handleOpenModal = () => {
		openModal();
	};

	return (
		<>
			<section className="dashboard container">
				<UploadForm albums={albums} />

				<AlbumsList
					albums={albums}
					onCreateClick={handleOpenModal}
					createButtonRef={createButtonRef}
				/>
			</section>

			<AlbumModal
				isOpen={isOpen}
				isVisible={isVisible}
				onClose={closeModal}
				firstFieldRef={firstFieldRef}
			/>
		</>
	);
}

