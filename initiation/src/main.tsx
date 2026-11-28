import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import '../../shared/ppc-da.js' // DA du club : choix mémorisé, logo, icône d'onglet
import { startCloud } from './lib/cloud'

// Connecté : la progression est aussi sauvegardée dans le compte.
startCloud()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
