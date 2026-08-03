import { useCallback, useRef, useState } from 'react';
import { useFileUpload } from 'lib/hooks/useFileUpload';
import { apiClient } from 'lib/httpClient';
import { FilePreview } from './FilePreview';

interface Album {
	id: string;
	data: {
		title: string;
	};
}

interface UploadFormProps {
	albums: Album[];
}

export function UploadForm({ albums }: UploadFormProps) {
	const fileInputRef = useRef<HTMLInputElement>(null);
	const [isUploading, setIsUploading] = useState(false);
	const [error, setError] = useState('');
	const [uploadedPhotos, setUploadedPhotos] = useState<
		Array<{ key: string; filename: string; url: string }>
	>([]);
	const {
		files,
		tree,
		previewStats,
		isDragging,
		formatBytes,
		processFiles,
		clearFiles,
		handleDragEnter,
		handleDragLeave,
		handleDragOver,
		handleDrop,
	} = useFileUpload();

	const handleFileChange = useCallback(
		(e: React.ChangeEvent<HTMLInputElement>) => {
			processFiles(e.target.files);
		},
		[processFiles]
	);

	const handleClear = useCallback(() => {
		if (fileInputRef.current) {
			fileInputRef.current.value = '';
		}
		clearFiles();
		setError('');
		setUploadedPhotos([]);
	}, [clearFiles]);

	const handleDropWithTree = useCallback(
		(e: React.DragEvent) => {
			handleDrop(e, fileInputRef);
		},
		[handleDrop]
	);

	const hasAlbums = albums.length > 0;

	const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (!files?.length) return;

		setIsUploading(true);
		setError('');
		setUploadedPhotos([]);

		try {
			const formData = new FormData(event.currentTarget);
			const response = await apiClient.post<{
				photos: Array<{ key: string; filename: string; url: string }>;
			}>('/v1/photos', formData, {
				headers: { 'Content-Type': 'multipart/form-data' },
			});
			setUploadedPhotos(response.data.photos);
		} catch (uploadError) {
			setError(
				uploadError instanceof Error
					? uploadError.message
					: 'Upload failed'
			);
		} finally {
			setIsUploading(false);
		}
	};

	return (
		<div className="card">
			<div className="card__header">
				<div>
					<h2 className="card__title">Add new photos</h2>
					<p className="card__subtitle">Drop in images or folders</p>
				</div>
				<span className="badge">JPG · PNG · WebP</span>
			</div>

			<form
				className="upload-form"
				method="post"
				encType="multipart/form-data"
				onSubmit={handleSubmit}
			>
				<div className="form-group">
					<label className="form-label" htmlFor="album">
						Album
					</label>
					<div className="select-wrapper">
						{hasAlbums ? (
							<select
								id="album"
								name="album"
								className="form-control"
								required
							>
								{albums.map((album) => (
									<option key={album.id} value={album.id}>
										{album.data.title}
									</option>
								))}
							</select>
						) : (
							<input
								id="album"
								name="album"
								type="text"
								className="form-control"
								defaultValue="uploads"
								aria-describedby="album-fallback-help"
								required
							/>
						)}
					</div>
					{!hasAlbums && (
						<p id="album-fallback-help" className="form-help">
							No content albums exist yet. Photos will use this
							storage prefix.
						</p>
					)}
				</div>

				<div className="form-group">
					<div className="form-label-row">
						<label className="form-label" htmlFor="photos">
							Photos or folders
						</label>
						<span className="pill">Files or directories</span>
					</div>
					<div
						className={`dropzone ${isDragging ? 'is-dragover' : ''}`}
						onDragEnter={handleDragEnter}
						onDragOver={handleDragOver}
						onDragLeave={handleDragLeave}
						onDrop={handleDropWithTree}
					>
						<input
							ref={fileInputRef}
							id="photos"
							name="photos"
							type="file"
							accept="image/*"
							multiple
							required
							aria-label="Upload photos or folders"
							onChange={handleFileChange}
						/>
						<div className="dropzone__content">
							<p className="dropzone__title">
								Drag and drop or click to browse
							</p>
						</div>
					</div>
				</div>

				{tree && (
					<FilePreview
						tree={tree}
						stats={previewStats}
						formatBytes={formatBytes}
						onClear={handleClear}
					/>
				)}

				<div className="form-group">
					<label className="form-label" htmlFor="notes">
						Notes (optional)
					</label>
					<textarea
						id="notes"
						name="notes"
						className="form-control"
						rows={3}
						placeholder="Shot list, location, lighting notes..."
					/>
				</div>

				<div className="form-actions">
					<button
						className="button button--primary"
						type="submit"
						disabled={!files?.length || isUploading}
					>
						{isUploading ? 'Uploading…' : 'Upload photos'}
					</button>
					<p className="form-help">
						Files are associated with the selected album. You can
						always reorganize later.
					</p>
				</div>

				{error && (
					<p
						className="upload-status upload-status--error"
						role="alert"
					>
						{error}
					</p>
				)}

				{uploadedPhotos.length > 0 && (
					<div className="upload-status" role="status">
						<p>
							{uploadedPhotos.length} photo(s) stored in Garage.
						</p>
						<ul>
							{uploadedPhotos.map((photo) => (
								<li key={photo.key}>
									<a
										href={photo.url}
										target="_blank"
										rel="noreferrer"
									>
										{photo.filename}
									</a>
								</li>
							))}
						</ul>
					</div>
				)}
			</form>
		</div>
	);
}
