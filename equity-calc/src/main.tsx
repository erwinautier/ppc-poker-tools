import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import '../../shared/ppc-da.js' // DA du club : choix mémorisé, logo, icône d'onglet
import { gate } from '../../shared/ppc-acces.js'

// Réservé aux adhérents (compte validé par le club) : sinon, écran du cadenas.
const root = document.getElementById('root')!
gate(root, () => createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
), "Le calculateur d'équité")
