import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import '../../shared/ppc-da.js' // DA du club : choix mémorisé, logo, icône d'onglet
import { startBackup } from './lib/sync'

// Connecté : le carnet est aussi sauvegardé dans le compte.
startBackup()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
