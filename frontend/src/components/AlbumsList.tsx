interface Album {
	id: string;
	data: {
		title: string;
		date: Date;
		description?: string;
	};
}

interface AlbumsListProps {
	albums: Album[];
	onCreateClick: () => void;
	createButtonRef?: React.RefObject<HTMLButtonElement | null>;
}

export function AlbumsList({
	albums,
	onCreateClick,
	createButtonRef,
}: AlbumsListProps) {
	return (
		<aside className="card card--secondary">
			<div className="card__header">
				<div>
					<h2 className="card__title">Albums</h2>
				</div>
			</div>

			{albums.length > 0 ? (
				<ul className="album-list">
					{albums.map((album) => (
						<li key={album.id} className="album-list__item">
							<div className="album-list__title">
								{album.data.title}
							</div>
							<div className="album-list__meta">
								<time dateTime={album.data.date.toISOString()}>
									{album.data.date.toLocaleDateString('en-US', {
										year: 'numeric',
										month: 'short',
										day: 'numeric',
									})}
								</time>
								{album.data.description && (
									<span>· {album.data.description}</span>
								)}
							</div>
						</li>
					))}
				</ul>
			) : (
				<div className="empty-hint">
					<p>No albums yet.</p>
					<p className="form-help">
						Create one first so new photos have a home.
					</p>
				</div>
			)}

			<div className="card__divider" aria-hidden="true"></div>

			<div className="album-create">
				<h3 className="card__title">New album</h3>

				<button
					ref={createButtonRef}
					className="button button--primary"
					type="button"
					onClick={onCreateClick}
					aria-expanded="false"
					aria-controls="album-modal"
				>
					Create
				</button>
			</div>
		</aside>
	);
}

