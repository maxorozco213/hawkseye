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

function facetsForImage(image: GalleryImage): string[] {
   const metadata = Object.entries(image.metadata ?? {}).flatMap(
      ([key, value]) =>
         (Array.isArray(value) ? value : [value]).map(
            (entry) => `${key}:${entry}`
         )
   )

   return [
      ...(image.tags ?? []).map((tag) => `#${tag}`),
      ...(image.albums ?? []).map((album) => `album:${album}`),
      ...(image.location ? [`location:${image.location}`] : []),
      ...(image.type ? [`type:${image.type}`] : []),
      ...(image.date ? [`date:${image.date}`] : []),
      ...metadata,
   ]
}

function normalizedFacet(facet: string) {
   return facet.startsWith('#') ? facet.slice(1).toLowerCase() : facet.toLowerCase()
}

export function SearchableGallery({
   images,
   emptyMessage = 'No photos match these filters.',
   showResultsInitially = true,
}: SearchableGalleryProps) {
   const [query, setQuery] = useState('')
   const [facet, setFacet] = useState<string | null>(null)
   const facets = useMemo(
      () =>
         Array.from(new Set(images.flatMap(facetsForImage))).sort((left, right) =>
            left.localeCompare(right)
         ),
      [images]
   )
   const visibleImages = useMemo(() => {
      const terms = query
         .toLowerCase()
         .split(/\s+/)
         .map((term) => term.trim())
         .filter(Boolean)
      const selected = facet ? normalizedFacet(facet) : null

      return images.filter((image) => {
         const values = searchableValues(image).map((value) =>
            value.toLowerCase()
         )
         const haystack = values.join(' ')
         const matchesQuery = terms.every((term) => haystack.includes(term))
         const matchesFacet = selected ? values.includes(selected) : true
         return matchesQuery && matchesFacet
      })
   }, [facet, images, query])
   const isFiltering = query.trim().length > 0 || facet !== null
   const showResults = showResultsInitially || isFiltering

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

            {facets.length > 0 && (
               <div className="photo-browser__facets" aria-label="Photo tags">
                  {facets.map((entry) => (
                     <button
                        key={entry}
                        type="button"
                        className={facet === entry ? 'is-active' : ''}
                        aria-pressed={facet === entry}
                        onClick={() => setFacet(facet === entry ? null : entry)}
                     >
                        {entry}
                     </button>
                  ))}
               </div>
            )}

            <p className="photo-browser__count" aria-live="polite">
               {showResults
                  ? `${visibleImages.length} of ${images.length}`
                  : `${images.length} searchable`}{' '}
               photo{images.length === 1 ? '' : 's'}
            </p>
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
