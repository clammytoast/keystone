# Browser connection

A browser on the same PC can use Keystone to fill and save logins. Off until you turn on **Settings → Browser connection**.

```
browser  <-- local named pipe -->  Keystone.exe (windows/BrowserLink.cs)  <-- host bridge -->  open vault (src/browser.js)
```

## The pipe

`\\.\pipe\Keystone.Browser.v1`, one caller at a time. Only the current Windows account is allowed; network logons are denied. The account owns the pipe, so a browser can refuse one that another account put up under the same name (Penguling does). Each message is a 4-byte little-endian length followed by that many bytes (at most 64 KiB). A connection carries one question and one answer.

## Pairing (once)

1. Browser → `{"op":"pair","commit": base64(SHA-256(browserPublic))}`
2. Keystone → `{"pub": base64(keystonePublic)}`
3. Browser → `{"pub": base64(browserPublic)}` (must match the commitment)
4. Both compute `key = SHA-256("keystone-browser-v1" || SHA-256(ECDH P-256 secret) || browserPublic || keystonePublic)` and show the first four bytes of `HMAC(key, "code")`, big-endian, modulo 1,000,000.
5. If the user confirms in Keystone → `{"paired": true}`. Both store the key with Windows' DPAPI.

Public keys are CNG `ECCPUBLICBLOB`s.

## A question

1. Browser → `{"op":"hello","nonce": base64(16 random bytes)}`; Keystone → `{"nonce": …}` or `{"error":"unpaired"}`.
2. `enc = HMAC(key, "enc" || browserNonce || keystoneNonce)`, `mac = HMAC(key, "mac" || …)`.
3. Request and reply are `IV (16) || AES-256-CBC || HMAC(mac, direction || IV || ciphertext)`, direction 1 from the browser and 2 from Keystone.

| request | reply |
|---|---|
| `{"type":"logins","url"}` | `{"logins":[{"id","title","username"}]}` |
| `{"type":"fill","url","id"}` | `{"username","password"}` |
| `{"type":"save","url","username","password"}` | `{"saved": true or false}` after you confirm in Keystone, where a missing username can be typed in |
| `{"type":"new","url","username","max"}` | `{"password"}` once a new entry holding it is saved, or `{"saved": false}` |

`new` makes a password with the generator's settings (no longer than `max`, if that is above 0). It adds an entry without asking, because the user chose it in the browser; replacing the password of an existing one asks first.

A locked vault answers `{"locked": true}` and comes to the front. Anything else that fails answers `{"error": "…"}`.

Entries match a page when the page is `https` and the entry's address has the same host and port (a leading `www.` is ignored). Entries in the Recycle Bin never match.
