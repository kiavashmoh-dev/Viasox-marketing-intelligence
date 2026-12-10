import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import Shell from './shell/Shell'

// The shell only. The old engine's boot (brain dev tools, VoC index
// pre-warm) runs in src/legacy/LegacyApp.tsx, the first time an outdated
// module is opened.
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Shell />
  </StrictMode>,
)
