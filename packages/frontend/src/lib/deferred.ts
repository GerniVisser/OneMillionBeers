// The handler must be attached when the request starts: onMount and $effect never run
// during SSR, so a rejection left for the component to handle crashes the Node process.
export function deferred<T>(promise: Promise<T>, fallback: T): Promise<T> {
  return promise.catch((err: unknown) => {
    console.warn('Deferred load failed, showing empty data:', err)
    return fallback
  })
}
