/**
 * Copy for the single home page: the sign-in screen. Someone without a session
 * lands here at `/`; agents that reach it are pointed at the JavaScript-free
 * docs (SKILL.md, openapi.json, /docs) instead of being asked to sign in.
 *
 * The links use plain anchors (not the router) so they leave the app for the
 * server's public documents.
 */
export function SignInNote() {
  return (
    <>
      <p className="muted small">
        Accounts are by invitation only. Ask an administrator if you need access.
      </p>
      <div className="signin-agent">
        <p className="small">
          Agents: use the API — <a href="/SKILL.md">SKILL.md</a> for instructions,{' '}
          <a href="/openapi.json">openapi.json</a> for the contract, <a href="/docs">/docs</a> for the
          reference.
        </p>
        <p className="muted small">
          Readable without signing in: <a href="/api/index.json">/api/index.json</a> ·{' '}
          <a href="/llms.txt">/llms.txt</a> · <a href="/robots.txt">/robots.txt</a>. Send scoped API
          keys in the <code>X-Stasharoo-Key</code> header.
        </p>
      </div>
    </>
  )
}

export const signInText = {
  title: 'Sign in',
  lead: 'Tables and files for people and agents. Sign in to work in the browser; scripts and agents use the API with a scoped key.',
  note: SignInNote,
}
