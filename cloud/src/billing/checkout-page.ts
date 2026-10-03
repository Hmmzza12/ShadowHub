import { config } from './paddle.ts'
import type { Env } from '../types.ts'

// Separate web page, never loaded inside the desktop WebView. Contains only the
// public Paddle client token; no Cloud session, API key or account identifier.
export function checkoutPage(env: Env): Response {
  const c = config(env),
    nonce = crypto.randomUUID().replaceAll('-', '')
  const token = JSON.stringify(c.token)
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SHADOW HUB Cloud checkout</title>
<body><h1>SHADOW HUB Cloud ${c.mode === 'sandbox' ? '— SANDBOX / TEST' : ''}</h1><p>Only Cloud synchronization is paid. All local backups and restores remain free.</p><p id="status" role="status">Opening Paddle checkout…</p>
<script src="https://cdn.paddle.com/paddle/v2/paddle.js" nonce="${nonce}"></script>
<script nonce="${nonce}">
const status=document.getElementById('status');
if(!/^txn_[a-z0-9]{26}$/.test(new URL(location.href).searchParams.get('_ptxn')||'')) status.textContent='Open checkout from SHADOW HUB Settings.';
else if(typeof Paddle==='undefined') status.textContent='Paddle could not load. Return to SHADOW HUB and retry the existing checkout.';
else { ${c.mode === 'sandbox' ? "Paddle.Environment.set('sandbox');" : ''}
Paddle.Initialize({token:${token},checkout:{settings:{displayMode:'overlay',allowLogout:false}},eventCallback:function(event){
if(event.name==='checkout.completed') status.textContent='Payment received — activating Cloud. Return to SHADOW HUB and refresh subscription status. Server verification is required.';
if(event.name==='checkout.closed') status.textContent='Checkout closed. Return to SHADOW HUB to check subscription status.';
}}); }
</script></body></html>`,
    {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
        'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}' https://cdn.paddle.com; frame-src https://*.paddle.com; connect-src https://*.paddle.com; img-src https://*.paddle.com data:; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action https://*.paddle.com`,
      },
    },
  )
}
