# openrouter-proxy

`POST /api/chat` with `{ model, messages }` forwards a request from the ivftube.com
calculators to OpenRouter, so the OpenRouter key never reaches the browser. The
answer comes back as OpenRouter sent it (`choices[0].message.content`).

Anyone on the internet can call it. What keeps strangers from spending the credit:

| Guard | Where | Limit |
| --- | --- | --- |
| Origin must be the site | `api/chat.js` | speed bump only, a script can fake it |
| Model must be one the site uses | `api/chat.js`, `MODELS` | `x-ai/grok-4.3` |
| Request size | `api/chat.js` | 30 messages, 20,000 characters |
| Answer size | `api/chat.js` | 4,000 tokens |
| Requests per visitor (IP address) | Vercel Firewall rule, below | 20 in 10 minutes |
| Total spend | OpenRouter dashboard, limit on the key | set by the owner |

If a page starts using another model, add it to `MODELS` first.

## Rate limit rule

It lives in the Vercel project `openrouter-proxy`, not in this code. In the
dashboard: Firewall > Rules > New rule.

- If: Method equals `POST`. Do not add a path: `/api/chat.js` and `/api/chat/` reach
  the same function, so a rule on `/api/chat` alone can be walked around.
- Then: Rate Limit, Fixed Window, 600 seconds, 20 requests, key IP Address, then
  Too Many Requests (429)

The Hobby plan allows one such rule per project, with a window of up to 10 minutes.
A visitor who goes over the limit sees the page's usual "could not reach the AI" message.

## Checks

`node --test` runs the tests. They never call OpenRouter.

This checks the live rate limit without spending anything, because the model is not
allowed. Expect `400` twenty times, then `429`:

```bash
for i in $(seq 25); do curl -s -o /dev/null -w '%{http_code} ' https://openrouter-proxy-six.vercel.app/api/chat -H 'Origin: https://ivftube.com' -H 'Content-Type: application/json' -d '{"model":"not-allowed","messages":[]}'; done; echo
```
