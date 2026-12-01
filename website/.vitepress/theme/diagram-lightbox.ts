import type { Router } from 'vitepress'

const SEL = '.mermaid-diagram, .layer-stack'

let overlay: HTMLElement | null = null
let viewport: HTMLElement | null = null
let stage: HTMLElement | null = null
let scale = 1
let tx = 0
let ty = 0
let natural = { w: 0, h: 0 }

function isEn() {
  return (document.documentElement.lang || 'zh').toLowerCase().startsWith('en')
}

function apply() {
  if (stage) stage.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`
}

function fit() {
  if (!viewport || !stage) return
  const vw = viewport.clientWidth
  const vh = viewport.clientHeight
  scale = Math.min((vw - 48) / natural.w, (vh - 48) / natural.h, 3)
  tx = (vw - natural.w * scale) / 2
  ty = (vh - natural.h * scale) / 2
  apply()
}

function zoomAt(factor: number, cx: number, cy: number) {
  const next = Math.min(6, Math.max(0.15, scale * factor))
  const real = next / scale
  tx = cx - (cx - tx) * real
  ty = cy - (cy - ty) * real
  scale = next
  apply()
}

function close() {
  if (!overlay) return
  overlay.classList.remove('open')
  document.body.style.overflow = ''
  if (stage) stage.innerHTML = ''
}

function buildOverlay() {
  if (overlay) return
  const en = isEn()
  overlay = document.createElement('div')
  overlay.className = 'dg-lightbox'
  overlay.innerHTML = `
    <div class="dg-lb-bar">
      <span class="dg-lb-title">${en ? 'Diagram viewer' : '图表查看器'}</span>
      <span class="dg-lb-hint">${en ? 'drag to pan · wheel to zoom · Esc to close' : '拖拽平移 · 滚轮缩放 · Esc 关闭'}</span>
      <button class="dg-lb-btn" data-act="out" title="${en ? 'Zoom out' : '缩小'}">−</button>
      <button class="dg-lb-btn" data-act="in" title="${en ? 'Zoom in' : '放大'}">＋</button>
      <button class="dg-lb-btn" data-act="fit" title="${en ? 'Fit to screen' : '适应屏幕'}">⤢</button>
      <button class="dg-lb-btn dg-lb-close" data-act="close" title="${en ? 'Close' : '关闭'}">✕</button>
    </div>
    <div class="dg-lb-viewport"><div class="dg-lb-stage"></div></div>`
  document.body.appendChild(overlay)
  viewport = overlay.querySelector('.dg-lb-viewport')
  stage = overlay.querySelector('.dg-lb-stage')

  overlay.addEventListener('click', e => {
    const btn = (e.target as HTMLElement).closest('[data-act]') as HTMLElement | null
    if (!btn) return
    const act = btn.dataset.act
    const cx = viewport!.clientWidth / 2
    const cy = viewport!.clientHeight / 2
    if (act === 'in') zoomAt(1.25, cx, cy)
    else if (act === 'out') zoomAt(0.8, cx, cy)
    else if (act === 'fit') fit()
    else if (act === 'close') close()
  })

  let dragging = false
  let lx = 0
  let ly = 0
  viewport.addEventListener('pointerdown', e => {
    dragging = true
    lx = e.clientX
    ly = e.clientY
    viewport!.setPointerCapture(e.pointerId)
    viewport!.classList.add('grabbing')
  })
  viewport.addEventListener('pointermove', e => {
    if (!dragging) return
    tx += e.clientX - lx
    ty += e.clientY - ly
    lx = e.clientX
    ly = e.clientY
    apply()
  })
  const end = () => {
    dragging = false
    viewport!.classList.remove('grabbing')
  }
  viewport.addEventListener('pointerup', end)
  viewport.addEventListener('pointercancel', end)
  viewport.addEventListener('wheel', e => {
    e.preventDefault()
    const r = viewport!.getBoundingClientRect()
    zoomAt(e.deltaY < 0 ? 1.15 : 0.87, e.clientX - r.left, e.clientY - r.top)
  }, { passive: false })

  document.addEventListener('keydown', e => {
    if (!overlay!.classList.contains('open')) return
    if (e.key === 'Escape') close()
    else if (e.key === '+' || e.key === '=') zoomAt(1.25, viewport!.clientWidth / 2, viewport!.clientHeight / 2)
    else if (e.key === '-') zoomAt(0.8, viewport!.clientWidth / 2, viewport!.clientHeight / 2)
    else if (e.key === '0') fit()
  })
}

/**
 * Open an <img> (screenshot) full-screen. The overlay, panning and zooming are shared with the
 * SVG viewer; only the content and the natural size differ.
 */
function openImage(img: HTMLImageElement, caption?: string) {
  buildOverlay()
  const en = isEn()
  overlay!.querySelector('.dg-lb-title')!.textContent = caption?.trim() || (en ? 'Image viewer' : '图片查看器')
  const clone = document.createElement('img')
  clone.src = img.currentSrc || img.src
  clone.alt = img.alt || ''
  clone.style.display = 'block'
  clone.style.maxWidth = 'none'
  stage!.innerHTML = ''
  stage!.appendChild(clone)
  stage!.style.transform = 'none'
  overlay!.classList.add('open')
  document.body.style.overflow = 'hidden'
  const done = () => {
    natural = { w: clone.naturalWidth || clone.width || 1, h: clone.naturalHeight || clone.height || 1 }
    fit()
  }
  if (clone.complete) done()
  else clone.addEventListener('load', done, { once: true })
}

function open(card: HTMLElement) {
  buildOverlay()
  const en = isEn()
  overlay!.querySelector('.dg-lb-title')!.textContent = en ? 'Diagram viewer' : '图表查看器'
  overlay!.querySelector('.dg-lb-hint')!.textContent = en
    ? 'drag to pan · wheel to zoom · Esc to close'
    : '拖拽平移 · 滚轮缩放 · Esc 关闭'

  const svg = card.querySelector(':scope > svg')
  let clone: HTMLElement
  if (svg) {
    clone = svg.cloneNode(true) as HTMLElement
    clone.removeAttribute('style')
    const vb = (svg as SVGSVGElement).viewBox.baseVal
    clone.setAttribute('width', String(Math.round(vb.width)))
    clone.setAttribute('height', String(Math.round(vb.height)))
  } else {
    clone = card.cloneNode(true) as HTMLElement
    clone.querySelectorAll('.dg-tools').forEach(n => n.remove())
    clone.style.margin = '0'
  }
  stage!.innerHTML = ''
  stage!.appendChild(clone)
  stage!.style.transform = 'none'
  overlay!.classList.add('open')
  document.body.style.overflow = 'hidden'
  const r = clone.getBoundingClientRect()
  natural = { w: r.width || 1, h: r.height || 1 }
  fit()
}

function attach(card: HTMLElement) {
  if (card.querySelector('.dg-tools') || card.closest('.dg-lightbox')) return
  // Move horizontal scrolling onto an inner wrapper. The toolbar is absolutely positioned in
  // the card, so while the card itself was the scroll container the button travelled with the
  // diagram and could scroll out of reach on a wide graph.
  const svg = card.querySelector(':scope > svg')
  if (svg && !card.querySelector(':scope > .dg-scroll')) {
    const scroll = document.createElement('div')
    scroll.className = 'dg-scroll'
    card.insertBefore(scroll, svg)
    scroll.appendChild(svg)
  }
  const en = isEn()
  const tools = document.createElement('div')
  tools.className = 'dg-tools'
  const btn = document.createElement('button')
  btn.className = 'dg-expand'
  btn.type = 'button'
  btn.title = en ? 'View fullscreen' : '全屏查看'
  btn.setAttribute('aria-label', btn.title)
  btn.innerHTML = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M6 1H1v5M10 1h5v5M6 15H1v-5M10 15h5v-5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>'
  btn.addEventListener('click', () => open(card))
  tools.appendChild(btn)
  card.appendChild(tools)
}

/**
 * Captions and screenshots are clickable too.
 *
 * The caption carries the hint "click to enlarge", and it previously did nothing: only the
 * diagram card itself had the handler. Both now open the lightbox, and the caption is a real
 * button for keyboard users.
 */
function attachFigures() {
  document.querySelectorAll<HTMLElement>('p.fig-cap').forEach((cap) => {
    if (cap.dataset.wired === '1') return
    const prev = cap.previousElementSibling as HTMLElement | null
    const card = prev?.matches(SEL) ? prev : null
    const shot = prev?.matches('p') ? prev.querySelector<HTMLImageElement>('img') : null
    if (!card && !shot) return
    cap.dataset.wired = '1'
    cap.setAttribute('role', 'button')
    cap.setAttribute('tabindex', '0')
    const label = cap.textContent?.trim() || (isEn() ? 'View fullscreen' : '全屏查看')
    cap.setAttribute('aria-label', label)
    const fire = () => {
      if (card) open(card)
      else if (shot) openImage(shot, cap.textContent ?? '')
    }
    cap.addEventListener('click', fire)
    cap.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        fire()
      }
    })
  })
  // The screenshot itself is the obvious thing to click; wire it as well.
  document.querySelectorAll<HTMLImageElement>('.vp-doc p > img:only-child').forEach((img) => {
    if (img.dataset.wired === '1') return
    img.dataset.wired = '1'
    const cap = img.parentElement?.nextElementSibling as HTMLElement | null
    img.style.cursor = 'zoom-in'
    img.addEventListener('click', () => openImage(img, cap?.textContent ?? img.alt))
  })
}

function scan() {
  document.querySelectorAll<HTMLElement>(SEL).forEach(attach)
  attachFigures()
}

export function setupDiagramLightbox(router: Router) {
  let pending = false
  const schedule = () => {
    if (pending) return
    pending = true
    requestAnimationFrame(() => {
      pending = false
      scan()
    })
  }
  const mo = new MutationObserver(schedule)
  mo.observe(document.body, { childList: true, subtree: true })
  router.onAfterRouteChange = () => {
    close()
    schedule()
  }
  schedule()
}