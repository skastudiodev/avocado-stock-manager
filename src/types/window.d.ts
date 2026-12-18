// Ambient typing for the preload bridge (window.api).
import type { AbacateApi } from './api'

declare global {
  interface Window {
    api: AbacateApi
  }
}

export {}
