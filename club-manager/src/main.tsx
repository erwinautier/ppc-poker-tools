import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { haReturn } from './lib/bar'
import '../../shared/ppc-da.js' // DA du club : choix mémorisé, logo, icône d'onglet

import { gate } from '../../shared/ppc-acces.js'
import { isDemo } from './lib/club'

// Retour de la page de paiement HelloAsso : on reprend sur la buvette.
if (haReturn(location.search) && !location.hash.startsWith('#/buvette')) history.replaceState(null, '', `${location.pathname}${location.search}#/buvette`)

// Sans compte validé, Le Club n'ouvre que la connexion, la page d'un tournoi, l'horloge
// et le comptoir (voir App.tsx). La démo (« ?demo »), elle, est réservée aux adhérents.
const root = document.getElementById('root')!
const start = () => createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
if (isDemo) gate(root, start, 'La démo du Club'); else start()
