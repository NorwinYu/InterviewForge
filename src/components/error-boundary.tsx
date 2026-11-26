import { Component, type ErrorInfo, type ReactNode } from 'react'

interface State {
  error: Error | null
}

/**
 * Render errors used to leave a blank page with no hint of what broke. Catch them,
 * keep the shell visible and offer a reload.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Keep the console trace: it is the only durable record in a local app.
    console.error('[ui] render error', error, info.componentStack)
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <div className="page" style={{ maxWidth: 720, margin: '12vh auto', padding: '0 24px' }}>
        <div className="eyebrow">UI error</div>
        <h1 className="page-title" style={{ fontSize: 26, marginTop: 6 }}>This screen failed to render</h1>
        <p className="page-sub" style={{ marginTop: 6 }}>
          The rest of the app and your local data are untouched. Reload to continue; if it keeps happening, the
          message below names the component that broke.
        </p>
        <pre
          className="mono"
          style={{
            marginTop: 16,
            padding: '12px 14px',
            borderRadius: 8,
            background: 'rgba(0,0,0,0.04)',
            border: '1px solid rgba(0,0,0,0.08)',
            fontSize: 11,
            lineHeight: 1.6,
            whiteSpace: 'pre-wrap',
            maxHeight: 260,
            overflow: 'auto',
          }}
        >
          {String(error.stack || error.message).slice(0, 1600)}
        </pre>
        <div style={{ marginTop: 16, display: 'flex', gap: 8 }}>
          <button className="btn btn-primary" onClick={() => window.location.reload()}>Reload</button>
          <button
            className="btn btn-outline"
            onClick={() => {
              this.setState({ error: null })
              window.location.hash = '#/dashboard'
            }}
          >
            Back to overview
          </button>
        </div>
      </div>
    )
  }
}
