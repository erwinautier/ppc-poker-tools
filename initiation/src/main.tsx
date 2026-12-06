import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import '../../shared/ppc-da.js' // repère administrateur du club (voir le module)
import { startCloud } from './lib/cloud'

// Connecté : la progression est aussi sauvegardée dans le compte.
startCloud()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
