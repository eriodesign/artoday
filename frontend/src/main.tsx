import React from 'react'
import ReactDOM from 'react-dom/client'
import './styles/fonts.css'
import './styles/global.css'

// Public viewers can block storage. Keep account and workspace initialization
// out of the player, including module-level reads of the signed-in session.
const Root = React.lazy(() => location.pathname === '/share/video'
  ? import('./PublicViralShare')
  : import('./AppRoot'))

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <React.Suspense fallback={null}><Root /></React.Suspense>
  </React.StrictMode>,
)
