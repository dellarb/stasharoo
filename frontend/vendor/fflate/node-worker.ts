// Workers are intentionally disabled in the JSVM build.
export default function disabled(..._args: unknown[]): never { throw new Error('Async compression workers unavailable') }
