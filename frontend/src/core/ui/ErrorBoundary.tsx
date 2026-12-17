import { Component, type ErrorInfo, type ReactNode } from 'react'

/**
 * A page that throws while rendering shows this instead of blanking the whole
 * tab, and the shell (nav, user menu) stays usable. CORE FILE. Keyed by path in
 * Shell, so navigating away clears it.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Page failed to render', error, info.componentStack)
  }

  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="notice notice-error" role="alert">
        <p>
          <strong>Something went wrong on this page.</strong> Nothing you saved has been lost.
        </p>
        <div className="row">
          <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
            Reload the page
          </button>
          <button type="button" className="btn" onClick={() => this.setState({ error: null })}>
            Try again
          </button>
        </div>
      </div>
    )
  }
}
