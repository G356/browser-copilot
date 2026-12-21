import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../ui/design-system.css'
import { AnnotatorApp } from './App'

document.documentElement.classList.add('bg-bg')
document.body.className = 'min-h-screen bg-bg font-sans text-ink antialiased'

const container = document.getElementById('root')
if (!container) throw new Error('Annotator root element is missing.')

createRoot(container).render(
  <StrictMode>
    <AnnotatorApp />
  </StrictMode>,
)
