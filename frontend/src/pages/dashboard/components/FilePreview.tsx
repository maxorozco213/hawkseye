import type { FileNode, TreeNode } from '../lib/hooks/useFileUpload';

interface FilePreviewProps {
	tree: TreeNode | null;
	stats: {
		photoCount: number;
		folderCount: number;
		totalSize: number;
	};
	formatBytes: (bytes: number) => string;
	onClear: () => void;
}

function FileNodeComponent({
	file,
	formatBytes,
}: {
	file: FileNode;
	formatBytes: (bytes: number) => string;
}) {
	return (
		<li className="tree__file">
			<div className="tree__row">
				{file.url ? (
					<img
						className="tree__thumb"
						src={file.url}
						alt={file.name}
						style={{
							width: '64px',
							height: '64px',
							objectFit: 'cover',
						}}
					/>
				) : (
					<span className="tree__marker" />
				)}
				<div className="tree__details">
					<div className="tree__label">{file.name}</div>
					<div className="tree__meta">
						{formatBytes(file.size)} · {file.type || 'file'}
					</div>
					<div className="tree__path">{file.path}</div>
				</div>
			</div>
		</li>
	);
}

function DirNodeComponent({
	node,
	formatBytes,
}: {
	node: TreeNode;
	formatBytes: (bytes: number) => string;
}) {
	const hasChildren = node.children.size > 0 || node.files.length > 0;

	return (
		<li className="tree__dir">
			<div className="tree__row">
				<span className="tree__marker tree__marker--dir" />
				<span className="tree__label">{node.name}</span>
			</div>
			{hasChildren && (
				<ul className="tree">
					{Array.from(node.children.values()).map((child, idx) => (
						<DirNodeComponent
							key={`${child.name}-${idx}`}
							node={child}
							formatBytes={formatBytes}
						/>
					))}
					{node.files.map((file, idx) => (
						<FileNodeComponent
							key={`${file.path}-${idx}`}
							file={file}
							formatBytes={formatBytes}
						/>
					))}
				</ul>
			)}
		</li>
	);
}

export function FilePreview({
	tree,
	stats,
	formatBytes,
	onClear,
}: FilePreviewProps) {
	const hasFiles = tree !== null;

	if (!hasFiles) return null;

	return (
		<div className="form-group preview-panel">
			<div className="preview-header">
				<button
					className="button"
					type="button"
					onClick={onClear}
				>
					Clear selection
				</button>
			</div>
			<div className="preview-summary">
				<span className="pill">
					{stats.photoCount} photo{stats.photoCount === 1 ? '' : 's'}
				</span>
				<span className="pill">
					{stats.folderCount} folder{stats.folderCount === 1 ? '' : 's'}
				</span>
				<span className="pill">{formatBytes(stats.totalSize)}</span>
			</div>
			<ul className="tree tree--root">
				{Array.from(tree.children.values()).map((child, idx) => (
					<DirNodeComponent
						key={`${child.name}-${idx}`}
						node={child}
						formatBytes={formatBytes}
					/>
				))}
				{tree.files.map((file, idx) => (
					<FileNodeComponent
						key={`${file.path}-${idx}`}
						file={file}
						formatBytes={formatBytes}
					/>
				))}
			</ul>
		</div>
	);
}

