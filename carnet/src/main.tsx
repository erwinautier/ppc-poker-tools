import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import '../../shared/ppc-da.js' // repère administrateur du club (voir le module)
import { gate } from '../../shared/ppc-acces.js'
import { isDemo } from './lib/club'
import { startBackup } from './lib/sync'

// Connecté : le carnet est aussi sauvegardé dans le compte.
startBackup()

// Sans compte validé, le Carnet n'ouvre que la connexion et les mains partagées par lien
// (voir App.tsx). La démo (« ?demo »), elle, est réservée aux adhérents.
const root = document.getElementById('root')!
const start = () => createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
if (isDemo) gate(root, start, 'La démo du Carnet'); else start()
