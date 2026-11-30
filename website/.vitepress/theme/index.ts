import DefaultTheme from 'vitepress/theme'
import { inBrowser } from 'vitepress'
import './custom.css'
import { setupDiagramLightbox } from './diagram-lightbox'

export default {
  ...DefaultTheme,
  enhanceApp(ctx: Parameters<NonNullable<typeof DefaultTheme.enhanceApp>>[0]) {
    DefaultTheme.enhanceApp?.(ctx)
    if (inBrowser) setupDiagramLightbox(ctx.router)
  },
}