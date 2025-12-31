import { apiClient } from 'lib/httpClient';
import { useEffect, useRef } from 'react';

interface AlbumModalProps {
	isOpen: boolean;
	isVisible: boolean;
	onClose: () => void;
	firstFieldRef: React.RefObject<HTMLElement | null>;
}

export function AlbumModal({
	isOpen,
	isVisible,
	onClose,
	firstFieldRef,
}: AlbumModalProps) {
	const modalRef = useRef<HTMLDivElement>(null);
	const dialogRef = useRef<HTMLDivElement>(null);
	const inputRef = useRef<HTMLInputElement>(null);

	// Connect the input ref to the firstFieldRef from the hook
	useEffect(() => {
		if (inputRef.current && firstFieldRef) {
			(firstFieldRef as React.RefObject<HTMLElement | null>).current =
				inputRef.current;
		}
	}, [firstFieldRef]);

	const handleBackdropClick = (e: React.MouseEvent) => {
		if (e.target === modalRef.current) {
			onClose();
		}
	};

	const handleOnSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
		e.preventDefault();
		const formData = new FormData(e.currentTarget);

		await apiClient.post('/albums', formData, {
			headers: {
				'Content-Type': 'multipart/form-data',
			},
		});
	};

	if (!isOpen) return null;

	return (
		<div
			ref={modalRef}
			className={`modal ${isVisible ? 'is-open' : ''}`}
			id="album-modal"
			role="dialog"
			aria-modal="true"
			aria-labelledby="album-modal-title"
			onClick={handleBackdropClick}
		>
			<div className="modal__backdrop" onClick={onClose}></div>
			<div ref={dialogRef} className="modal__dialog">
				<div className="modal__header">
					<div>
						<h3 className="modal__title" id="album-modal-title">
							New album
						</h3>
					</div>
					<button
						className="modal__close"
						type="button"
						onClick={onClose}
						aria-label="Close album creation"
					>
						X
					</button>
				</div>

				<form
					className="upload-form"
					method="post"
					onSubmit={handleOnSubmit}
				>
					<div className="form-group">
						<label className="form-label" htmlFor="album-title">
							Title
						</label>
						<input
							ref={inputRef}
							id="album-title"
							name="album-title"
							type="text"
							className="form-control"
							required
						/>
					</div>

					<div className="form-row">
						<div className="form-group">
							<label className="form-label" htmlFor="album-date">
								Start date
							</label>
							<input
								id="album-date"
								name="album-date"
								type="date"
								className="form-control"
								defaultValue={new Date().toISOString().split('T')[0]}
								required
							/>
						</div>

						<div className="form-group">
							<label className="form-label" htmlFor="album-end-date">
								End date (optional)
							</label>
							<input
								id="album-end-date"
								name="album-end-date"
								type="date"
								className="form-control"
							/>
						</div>
					</div>

					<div className="form-group">
						<label className="form-label" htmlFor="album-location">
							Location (optional)
						</label>
						<input
							id="album-location"
							name="album-location"
							type="text"
							className="form-control"
							placeholder="City, venue, coordinates..."
						/>
					</div>

					<div className="form-group">
						<label className="form-label" htmlFor="album-cover">
							Cover image path or URL (optional)
						</label>
						<input
							id="album-cover"
							name="album-cover"
							type="text"
							className="form-control"
						/>
						<p className="form-help"></p>
					</div>

					<div className="form-group">
						<label className="form-label" htmlFor="album-description">
							Description (optional)
						</label>
						<textarea
							id="album-description"
							name="album-description"
							className="form-control"
							rows={2}
						/>
					</div>

					<div className="form-actions">
						<button className="button button--primary" type="submit">
							Create album
						</button>
						<button
							className="button"
							type="button"
							onClick={onClose}
						>
							Cancel
						</button>
						<p className="form-help">
							Albums appear above once created.
						</p>
					</div>
				</form>
			</div>
		</div>
	);
}
