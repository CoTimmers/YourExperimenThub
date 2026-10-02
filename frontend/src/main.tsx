import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { AuthProvider } from './context/AuthContext.tsx'
import { languageFromSearch, loadParticipantStrings } from './lib/i18n/participant.ts'

// A study or invitation link names its language (`?lang=`): its texts (a
// separate chunk for fr/nl/de) load alongside the page code; the page waits
// for them either way.
const linkLanguage = languageFromSearch(window.location.search)
if (linkLanguage) void loadParticipantStrings(linkLanguage).catch(() => undefined)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AuthProvider>
      <App />
    </AuthProvider>
  </StrictMode>,
)
