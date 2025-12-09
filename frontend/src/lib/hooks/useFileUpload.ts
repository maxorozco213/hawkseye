import type React from 'react';
import { useCallback, useRef, useState } from 'react';

export interface FileNode {
	name: string;
	path: string;
	size: number;
	type: string;
	url?: string;
}

export interface TreeNode {
	name: string;
	children: Map<string, TreeNode>;
	files: FileNode[];
}

interface FilePreviewStats {
	photoCount: number;
	folderCount: number;
	totalSize: number;
}

export function useFileUpload() {
	const [files, setFiles] = useState<FileList | null>(null);
	const [tree, setTree] = useState<TreeNode | null>(null);
	const [previewStats, setPreviewStats] = useState<FilePreviewStats>({
		photoCount: 0,
		folderCount: 0,
		totalSize: 0,
	});
	const [isDragging, setIsDragging] = useState(false);
	const objectUrlsRef = useRef<string[]>([]);

	const formatBytes = useCallback((bytes: number): string => {
		if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
		const units = ['B', 'KB', 'MB', 'GB'];
		const exponent = Math.min(
			Math.floor(Math.log(bytes) / Math.log(1024)),
			units.length - 1
		);
		const value = bytes / 1024 ** exponent;
		const decimals = value >= 10 || exponent === 0 ? 0 : 1;
		return `${value.toFixed(decimals)} ${units[exponent]}`;
	}, []);

	const isImageFile = useCallback((file: File): boolean => {
		return (
			file.type.startsWith('image/') ||
			/\.(png|jpe?g|webp|avif|gif|heic)$/i.test(file.name)
		);
	}, []);

	const createNode = useCallback((name: string): TreeNode => {
		return {
			name,
			children: new Map(),
			files: [],
		};
	}, []);

	const processFiles = useCallback(
		(fileList: FileList | null) => {
			// Clean up previous object URLs
			objectUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
			objectUrlsRef.current = [];

			if (!fileList || fileList.length === 0) {
				setFiles(null);
				setPreviewStats({
					photoCount: 0,
					folderCount: 0,
					totalSize: 0,
				});
				return null;
			}

			setFiles(fileList);

			const root = createNode('root');
			const folderPaths = new Set<string>();
			let imageCount = 0;
			let totalSize = 0;

			Array.from(fileList).forEach((file: File) => {
				const path =
					(file as File & { webkitRelativePath?: string })
						.webkitRelativePath || file.name;
				const segments = path.split('/').filter(Boolean);
				const dirSegments = segments.slice(0, -1);
				let current = root;
				let currentPath = '';

				dirSegments.forEach((segment: string) => {
					currentPath = currentPath
						? `${currentPath}/${segment}`
						: segment;
					folderPaths.add(currentPath);

					if (!current.children.has(segment)) {
						current.children.set(segment, createNode(segment));
					}

					current = current.children.get(segment)!;
				});

				const isImage = isImageFile(file);

				if (isImage) imageCount += 1;
				totalSize += file.size;

				const url = isImage ? URL.createObjectURL(file) : undefined;

				if (url) objectUrlsRef.current.push(url);

				current.files.push({
					name: file.name,
					path,
					size: file.size,
					type: file.type || 'file',
					url,
				});
			});

			setPreviewStats({
				photoCount: imageCount,
				folderCount: folderPaths.size,
				totalSize,
			});

			setTree(root);
			return root;
		},
		[createNode, isImageFile]
	);

	const clearFiles = useCallback(() => {
		objectUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
		objectUrlsRef.current = [];
		setFiles(null);
		setTree(null);
		setPreviewStats({
			photoCount: 0,
			folderCount: 0,
			totalSize: 0,
		});
	}, []);

	const handleDragEnter = useCallback((e: React.DragEvent) => {
		e.preventDefault();
		setIsDragging(true);
	}, []);

	const handleDragLeave = useCallback((e: React.DragEvent) => {
		e.preventDefault();
		setIsDragging(false);
	}, []);

	const handleDragOver = useCallback((e: React.DragEvent) => {
		e.preventDefault();
		setIsDragging(true);
	}, []);

	const handleDrop = useCallback(
		(
			e: React.DragEvent,
			fileInputRef: React.RefObject<HTMLInputElement | null>
		) => {
			e.preventDefault();
			setIsDragging(false);

			const droppedFiles = e.dataTransfer?.files;
			if (!droppedFiles || droppedFiles.length === 0) return;

			processFiles(droppedFiles);

			if (fileInputRef.current) {
				const dataTransfer = new DataTransfer();
				Array.from(droppedFiles).forEach((file: File) =>
					dataTransfer.items.add(file)
				);
				fileInputRef.current.files = dataTransfer.files;
			}
		},
		[processFiles]
	);

	return {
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
	};
}
