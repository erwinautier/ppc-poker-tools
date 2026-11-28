import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import '../../shared/ppc-da.js' // DA du club : choix mémorisé, logo, icône d'onglet
import { gate, refreshAccess } from '../../shared/ppc-acces.js'
import { supabase } from './lib/supabase'

// Réservé aux adhérents (compte validé par le club) : sinon, écran du cadenas.
const root = document.getElementById('root')!
gate(root, () => createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
), 'Le Poker Trainer')

// La session vient d'être rafraîchie par le client : on revérifie avec un jeton valable.
void supabase.auth.getSession().then(() => refreshAccess())
