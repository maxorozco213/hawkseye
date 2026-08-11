(() => {
  'use strict'

  const itemsFor = (root) => [...root.querySelectorAll('[data-gallery-item]')]

  function createLightbox(items, startIndex, trigger) {
    let index = startIndex
    const overlay = document.createElement('div')
    overlay.className = 'lightbox is-open'
    overlay.setAttribute('role', 'dialog')
    overlay.setAttribute('aria-modal', 'true')
    overlay.setAttribute('aria-label', 'Image lightbox')
    overlay.innerHTML = `
      <div class="lightbox__content">
        <button class="lightbox__close" type="button" aria-label="Close lightbox">×</button>
        <button class="lightbox__nav lightbox__nav--prev" type="button" aria-label="Previous image">‹</button>
        <img class="lightbox__image" alt="" decoding="async" fetchpriority="high">
        <button class="lightbox__nav lightbox__nav--next" type="button" aria-label="Next image">›</button>
        <div class="lightbox__counter" aria-live="polite"></div>
      </div>`
    document.body.append(overlay)
    document.body.classList.add('lightbox-open')

    const content = overlay.querySelector('.lightbox__content')
    const image = overlay.querySelector('.lightbox__image')
    const counter = overlay.querySelector('.lightbox__counter')
    const previous = overlay.querySelector('.lightbox__nav--prev')
    const next = overlay.querySelector('.lightbox__nav--next')
    const closeButton = overlay.querySelector('.lightbox__close')

    const render = () => {
      const item = items[index]
      image.src = item.dataset.src || ''
      image.alt = item.dataset.alt || ''
      image.width = Number(item.dataset.width) || 0
      image.height = Number(item.dataset.height) || 0
      counter.textContent = `${index + 1} / ${items.length}`
      previous.disabled = index === 0
      next.disabled = index === items.length - 1
    }
    const close = () => {
      document.body.classList.remove('lightbox-open')
      overlay.remove()
      trigger?.focus()
      window.removeEventListener('keydown', onKey)
    }
    const go = (delta) => {
      const nextIndex = index + delta
      if (nextIndex < 0 || nextIndex >= items.length) return
      index = nextIndex
      render()
    }
    const onKey = (event) => {
      if (event.key === 'Escape') close()
      if (event.key === 'ArrowLeft') go(-1)
      if (event.key === 'ArrowRight') go(1)
    }
    closeButton.addEventListener('click', close)
    previous.addEventListener('click', () => go(-1))
    next.addEventListener('click', () => go(1))
    content.addEventListener('click', (event) => {
      if (event.target === content) close()
    })
    window.addEventListener('keydown', onKey)
    render()
    closeButton.focus()
  }

  function setupGallery(root) {
    const search = root.querySelector('[data-gallery-search]')
    const grid = root.querySelector('[data-gallery-grid]')
    if (!grid) return

    const filter = () => {
      const terms = (search?.value || '').toLowerCase().trim().split(/\s+/).filter(Boolean)
      let visible = 0
      itemsFor(root).forEach((item) => {
        const matches = terms.every((term) => (item.dataset.search || '').toLowerCase().includes(term))
        item.hidden = !matches
        if (matches) visible += 1
      })
      let empty = root.querySelector('[data-gallery-empty]')
      if (terms.length && visible === 0) {
        if (!empty) {
          empty = document.createElement('div')
          empty.className = 'empty-state'
          empty.dataset.galleryEmpty = ''
          empty.innerHTML = '<p>No photos match your search.</p>'
          grid.parentElement.append(empty)
        }
        empty.hidden = false
      } else if (empty) {
        empty.hidden = true
      }
    }
    search?.addEventListener('input', filter)

    itemsFor(root).forEach((item) => {
      item.addEventListener('error', () => item.remove(), true)
      item.addEventListener('click', () => {
        const currentItems = itemsFor(root).filter((entry) => !entry.hidden)
        createLightbox(currentItems, currentItems.indexOf(item), item)
      })
      item.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          item.click()
        }
      })
    })
  }

  document.querySelectorAll('[data-gallery-root]').forEach(setupGallery)
})()
