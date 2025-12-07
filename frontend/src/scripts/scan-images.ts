import { config } from 'dotenv';
import { existsSync } from 'fs';
import { mkdir, readdir, readFile, stat, writeFile } from 'fs/promises';
import { basename, extname, dirname as getDirname, join } from 'path';
import { fileURLToPath } from 'url';

// Load environment variables
config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = getDirname(__filename);

interface AlbumData {
  title: string;
  description?: string;
  date: string;
  cover?: string;
  featured?: boolean;
}

const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp', '.avif', '.gif'];

async function scanDirectory(dirPath: string): Promise<string[]> {
  const entries = await readdir(dirPath, { withFileTypes: true });
  const images: string[] = [];

  for (const entry of entries) {
    const fullPath = join(dirPath, entry.name);
    
    if (entry.isDirectory()) {
      const subImages = await scanDirectory(fullPath);

      images.push(...subImages);

    } else if (entry.isFile()) {
      const ext = extname(entry.name).toLowerCase();
		
      if (IMAGE_EXTENSIONS.includes(ext)) {
        images.push(fullPath);
      }
    }
  }

  return images;
}

async function findAlbums(imageDir: string): Promise<Map<string, string[]>> {
  const albums = new Map<string, string[]>();
  
  if (!existsSync(imageDir)) {
    console.warn(`Image directory does not exist: ${imageDir}`);
    return albums;
  }

  const entries = await readdir(imageDir, { withFileTypes: true });

  for (const entry of entries) {
    if (entry.isDirectory()) {
      // Skip special directories
      if (entry.name === 'featured' || entry.name.startsWith('.')) {
        continue;
      }
      
      const albumPath = join(imageDir, entry.name);
      const images = await scanDirectory(albumPath);
      
      if (images.length > 0) {
        albums.set(entry.name, images);
      }
    }
  }

  return albums;
}

async function findFeaturedImages(imageDir: string): Promise<string[]> {
  const featuredDir = join(imageDir, 'featured');
  
  if (!existsSync(featuredDir)) {
    return [];
  }

  return await scanDirectory(featuredDir);
}

async function generateAlbumMetadata(
  albumName: string,
  images: string[],
  contentDir: string
): Promise<void> {
  const albumDir = join(contentDir, 'albums', albumName);
  const imagesDir = join(albumDir, 'images');
  const indexPath = join(albumDir, 'index.md');

  // Create directories
  await mkdir(imagesDir, { recursive: true });

  // Find cover image (first image)
  const coverImage = images[0];
  const coverRelative = `./images/${basename(coverImage)}`;

  // Generate album metadata
  const albumData: AlbumData = {
    title: albumName
      .split(/[-_]/)
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' '),
    description: `Album: ${albumName}`,
    date: new Date().toISOString().split('T')[0],
    cover: coverRelative,
    featured: false,
  };

  // Check if existing metadata exists
  if (existsSync(indexPath)) {
    try {
      const existingContent = await readFile(indexPath, 'utf-8');
      const frontmatterMatch = existingContent.match(/^---\n([\s\S]*?)\n---/);
      
      if (frontmatterMatch) {
        // Parse existing frontmatter and preserve custom fields
        const existingFrontmatter = frontmatterMatch[1];
        const titleMatch = existingFrontmatter.match(/title:\s*(.+)/);
        const descMatch = existingFrontmatter.match(/description:\s*(.+)/);
        const dateMatch = existingFrontmatter.match(/date:\s*(.+)/);
        const featuredMatch = existingFrontmatter.match(/featured:\s*(.+)/);

        if (titleMatch) albumData.title = titleMatch[1].trim().replace(/['"]/g, '');
        if (descMatch) albumData.description = descMatch[1].trim().replace(/['"]/g, '');
        if (dateMatch) albumData.date = dateMatch[1].trim();
        if (featuredMatch) albumData.featured = featuredMatch[1].trim() === 'true';
      }
    } catch (error) {
      console.warn(`Could not read existing metadata for ${albumName}:`, error);
    }
  }

  // Write metadata file
  const frontmatter = `---
title: "${albumData.title}"
description: "${albumData.description || ''}"
date: ${albumData.date}
cover: ${coverRelative}
featured: ${albumData.featured}
---

`;

  await writeFile(indexPath, frontmatter, 'utf-8');

  // Get list of current symlinks to clean up removed images
  const currentSymlinks = new Set<string>();
  if (existsSync(imagesDir)) {
    try {
      const existingFiles = await readdir(imagesDir);
      for (const file of existingFiles) {
        const filePath = join(imagesDir, file);
        const stats = await stat(filePath);
        if (stats.isSymbolicLink() || stats.isFile()) {
          currentSymlinks.add(file);
        }
      }
    } catch (error) {
      // Directory might not exist yet, that's okay
    }
  }

  // Create symlinks for images
  const newImageNames = new Set<string>();
  for (const imagePath of images) {
    const imageName = basename(imagePath);
    newImageNames.add(imageName);
    const symlinkPath = join(imagesDir, imageName);

    // Remove existing symlink/file if it exists
    if (existsSync(symlinkPath)) {
      const stats = await stat(symlinkPath);
      if (stats.isSymbolicLink() || stats.isFile()) {
        await import('fs/promises').then((fs) => fs.unlink(symlinkPath));
      }
    }

    // Create symlink to external image
    try {
      await import('fs').then((fs) => {
        fs.symlinkSync(imagePath, symlinkPath);
      });
    } catch (error: any) {
      if (error.code !== 'EEXIST') {
        console.warn(`Could not create symlink for ${imageName}:`, error.message);
      }
    }
  }

  // Clean up symlinks for images that no longer exist
  for (const oldSymlink of currentSymlinks) {
    if (!newImageNames.has(oldSymlink)) {
      const symlinkPath = join(imagesDir, oldSymlink);
      try {
        await import('fs/promises').then((fs) => fs.unlink(symlinkPath));
        console.log(`  Removed old symlink: ${oldSymlink}`);
      } catch (error) {
        // Ignore errors when cleaning up
      }
    }
  }

  console.log(`✓ Processed album "${albumName}" with ${images.length} images`);
}

async function main() {
  // Try to load .env from project root
  const projectRoot = join(__dirname, '../..');
  config({ path: join(projectRoot, '.env') });
  
//   const imageDir = process.env.IMAGE_DIRECTORY;
  const imageDir = "../source";

  if (!imageDir || imageDir.trim() === '') {
    // If not set, check if we're in a CI/build environment
    const isCI = process.env.CI === 'true';
    const skipScan = process.env.SKIP_SCAN === 'true';
    
    if (isCI || skipScan) {
      console.warn('WARNING: IMAGE_DIRECTORY not set, skipping image scan');
      console.warn('This is normal in CI environments where images are already symlinked');
      return;
    }
    
    console.error('ERROR: IMAGE_DIRECTORY environment variable is not set');
    console.error('Please create a .env file in the project root with:');
    console.error('IMAGE_DIRECTORY=/path/to/your/images');
    console.error('\nOr set it as an environment variable:');
    console.error('export IMAGE_DIRECTORY=/path/to/your/images');
    console.error('\nTo skip scanning (e.g., in CI), set: SKIP_SCAN=true');
    process.exit(1);
  }

  if (!existsSync(imageDir)) {
    console.error(`ERROR: Image directory does not exist: ${imageDir}`);
    console.error('Please check that the path is correct in your .env file');
    process.exit(1);
  }

  const contentDir = join(process.cwd(), 'src', 'content');
  const albumsDir = join(contentDir, 'albums');

  // Ensure albums directory exists
  await mkdir(albumsDir, { recursive: true });

  console.log(`Scanning image directory: ${imageDir}`);
  const albums = await findAlbums(imageDir);

  if (albums.size === 0) {
    console.warn('No albums found in image directory');
    return;
  }

  console.log(`Found ${albums.size} album(s)`);

  for (const [albumName, images] of albums) {
    await generateAlbumMetadata(albumName, images, contentDir);
  }

  // Handle featured images
  console.log('\nScanning for featured images...');
  const featuredImages = await findFeaturedImages(imageDir);
  
  const featuredDir = join(contentDir, 'featured', 'images');
  await mkdir(featuredDir, { recursive: true });

  // Get list of current featured symlinks to clean up removed images
  const currentFeaturedSymlinks = new Set<string>();
  if (existsSync(featuredDir)) {
    try {
      const existingFiles = await readdir(featuredDir);
      for (const file of existingFiles) {
        const filePath = join(featuredDir, file);
        const stats = await stat(filePath);
        if (stats.isSymbolicLink() || stats.isFile()) {
          currentFeaturedSymlinks.add(file);
        }
      }
    } catch (error) {
      // Directory might not exist yet, that's okay
    }
  }

  if (featuredImages.length > 0) {
    const newFeaturedNames = new Set<string>();
    
    // Create symlinks for featured images
    for (const imagePath of featuredImages) {
      const imageName = basename(imagePath);
      newFeaturedNames.add(imageName);
      const symlinkPath = join(featuredDir, imageName);

      // Remove existing symlink/file if it exists
      if (existsSync(symlinkPath)) {
        const stats = await stat(symlinkPath);
        if (stats.isSymbolicLink() || stats.isFile()) {
          await import('fs/promises').then((fs) => fs.unlink(symlinkPath));
        }
      }

      // Create symlink to external image
      try {
        await import('fs').then((fs) => {
          fs.symlinkSync(imagePath, symlinkPath);
        });
      } catch (error: any) {
        if (error.code !== 'EEXIST') {
          console.warn(`Could not create symlink for ${imageName}:`, error.message);
        }
      }
    }

    // Clean up symlinks for featured images that no longer exist
    for (const oldSymlink of currentFeaturedSymlinks) {
      if (!newFeaturedNames.has(oldSymlink)) {
        const symlinkPath = join(featuredDir, oldSymlink);
        try {
          await import('fs/promises').then((fs) => fs.unlink(symlinkPath));
          console.log(`  Removed old featured symlink: ${oldSymlink}`);
        } catch (error) {
          // Ignore errors when cleaning up
        }
      }
    }

    console.log(`✓ Processed ${featuredImages.length} featured image(s)`);
  } else {
    // Clean up all featured symlinks if no featured images exist
    for (const oldSymlink of currentFeaturedSymlinks) {
      const symlinkPath = join(featuredDir, oldSymlink);
      try {
        await import('fs/promises').then((fs) => fs.unlink(symlinkPath));
      } catch (error) {
        // Ignore errors when cleaning up
      }
    }
  }

  console.log('\n✓ Image scanning complete!');
}

main().catch((error) => {
  console.error('Error scanning images:', error);
  process.exit(1);
});

