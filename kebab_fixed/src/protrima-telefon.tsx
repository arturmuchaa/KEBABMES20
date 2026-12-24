/** Wejście PROTRIMY na telefon: osobna, mała strona — sam podgląd, te same dane i konta co biuro. */
import React from 'react'
import ReactDOM from 'react-dom/client'
import '@fontsource/ibm-plex-sans/latin-400.css'
import '@fontsource/ibm-plex-sans/latin-ext-400.css'
import '@fontsource/ibm-plex-sans/latin-500.css'
import '@fontsource/ibm-plex-sans/latin-ext-500.css'
import '@fontsource/ibm-plex-sans/latin-600.css'
import '@fontsource/ibm-plex-sans/latin-ext-600.css'
import './protrima/styles/tokens.css'
import './protrima/telefon/telefon.css'
import { ErrorBoundary, installGlobalErrorLogger } from '@/components/ErrorBoundary'
import { AuthProvider } from '@/features/auth/AuthContext'
import { Telefon } from './protrima/telefon/Telefon'

installGlobalErrorLogger()
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode><ErrorBoundary><AuthProvider><Telefon /></AuthProvider></ErrorBoundary></React.StrictMode>
)
