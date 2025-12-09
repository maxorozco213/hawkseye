import { useCallback, useRef } from 'react';
import { useFileUpload } from '../../../lib/hooks/useFileUpload';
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
	const {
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
	}, [clearFiles]);

	const handleDropWithTree = useCallback(
		(e: React.DragEvent) => {
			handleDrop(e, fileInputRef);
		},
		[handleDrop]
	);

	const hasAlbums = albums.length > 0;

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
							<select
								id="album"
								name="album"
								className="form-control"
								disabled
							>
								<option>Create an album to enable uploads</option>
							</select>
						)}
					</div>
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
						disabled={!hasAlbums}
					>
						Upload photos
					</button>
					<p className="form-help">
						Files are associated with the selected album. You can
						always reorganize later.
					</p>
				</div>
			</form>
		</div>
	);
}

