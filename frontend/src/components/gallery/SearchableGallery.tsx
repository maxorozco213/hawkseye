import { useMemo, useState } from 'react'
import { Gallery, type GalleryImage } from './Gallery'
import './SearchableGallery.css'

interface SearchableGalleryProps {
   images: GalleryImage[]
   emptyMessage?: string
   showResultsInitially?: boolean
}

function searchableValues(image: GalleryImage): string[] {
   const metadata = Object.entries(image.metadata ?? {}).flatMap(
      ([key, value]) => {
         const values = Array.isArray(value) ? value : [value]
         return values.flatMap((entry) => [entry, `${key}:${entry}`])
      }
   )

   return [
      image.title ?? '',
      image.alt,
      ...(image.tags ?? []),
      ...(image.albums ?? []),
      ...(image.albums ?? []).map((album) => `album:${album}`),
      image.location ?? '',
      image.location ? `location:${image.location}` : '',
      image.date ?? '',
      image.date ? `date:${image.date}` : '',
      image.type ?? '',
      image.type ? `type:${image.type}` : '',
      ...metadata,
   ].filter(Boolean)
}

export function SearchableGallery({
   images,
   emptyMessage = 'No photos match your search.',
   showResultsInitially = true,
}: SearchableGalleryProps) {
   const [query, setQuery] = useState('')
   const visibleImages = useMemo(() => {
      const terms = query
         .toLowerCase()
         .split(/\s+/)
         .map((term) => term.trim())
         .filter(Boolean)
      return images.filter((image) => {
         const values = searchableValues(image).map((value) =>
            value.toLowerCase()
         )
         const haystack = values.join(' ')
         const matchesQuery = terms.every((term) => haystack.includes(term))
         return matchesQuery
      })
   }, [images, query])
   const showResults = showResultsInitially || query.trim().length > 0

   return (
      <section className="photo-browser" aria-label="Search photos">
         <div className="photo-browser__controls">
            <label className="photo-browser__search">
               <span className="photo-browser__label">Search photos</span>
               <input
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
               placeholder="Tag, location, date, type…"
               />
            </label>
         </div>

         {showResults && visibleImages.length > 0 ? (
            <Gallery images={visibleImages} />
         ) : showResults ? (
            <div className="empty-state">
               <p>{emptyMessage}</p>
            </div>
         ) : null}
      </section>
   )
}
