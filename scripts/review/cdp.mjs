// Talks to a PORTABLE SHADOW HUB test exe over the WebView2 DevTools port, for review and
// acceptance setup only. Start the exe with
//   WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<port> --remote-debugging-address=127.0.0.1
// Values are passed to the page as JSON, never typed into source text, so Windows paths keep
// their backslashes (a hand-escaped path once reached the app as "E:Code…" with a tab in it).

/** A page expression that calls one Tauri command with these arguments. */
export function invokeExpression(command, args = {}) {
  return `window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)}, ${JSON.stringify(args)})`
}

/** Evaluates an expression in the app's page and returns its JSON value; page errors throw. */
export async function evaluate(port, expression) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
  const page = targets.find((target) => target.type === 'page')
  if (!page) throw new Error('No app page on this DevTools port')
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  socket.send(
    JSON.stringify({
      id: 1,
      method: 'Runtime.evaluate',
      params: { expression, awaitPromise: true, returnByValue: true },
    }),
  )
  const reply = await new Promise((resolve) =>
    socket.addEventListener('message', (event) => {
      const data = JSON.parse(event.data)
      if (data.id === 1) resolve(data)
    }),
  )
  socket.close()
  const details = reply.result?.exceptionDetails
  if (details)
    throw new Error(
      String(
        details.exception?.value ??
          details.exception?.description ??
          'page error',
      ),
    )
  return reply.result?.result?.value
}

/** Calls one Tauri command in the app. */
export function invoke(port, command, args) {
  return evaluate(port, invokeExpression(command, args))
}
