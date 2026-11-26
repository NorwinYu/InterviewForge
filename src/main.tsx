import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { AppProvider } from './state'
import { LangProvider } from './i18n'
import { ToastProvider } from './components/ui'
import { ConfirmProvider } from './components/confirm'
import './index.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppProvider>
      <LangProvider>
        <ToastProvider>
          <ConfirmProvider>
            <App />
          </ConfirmProvider>
        </ToastProvider>
      </LangProvider>
    </AppProvider>
  </StrictMode>,
)
