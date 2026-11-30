# AATAX API test app

A small stand-in for a practice's own software, used to try AATAX's practice API
end to end. It isn't part of AATAX.

> Example code, provided as is, for trying the API. It isn't production code: it keeps
> the API key in a plain text file on this computer, and it has no tests.

- **Server** (`server.js`, Node 20+, no dependencies): keeps the AATAX API key in
  `data/config.json`, serves the page, and passes the page's calls to AATAX with
  the key, an `Idempotency-Key` on every change and `X-Acting-User`. It listens on
  this computer only, and keeps a log of the last 100 calls.
- **Page** (`public/`):
    - **Clients:** add, edit (name, email, phone), archive and restore, and ask HMRC for authorisation again.
    - **Records:** list, add, change and remove them.
    - **Quarterly update:** preview from the records, then send with the preview's `previewId`. If the records changed since the preview, AATAX refuses with `figures_changed` and the new preview is shown.
    - **Year end:** check with HMRC, confirm each business and the client's other income and losses, ask HMRC to calculate, show the calculation, tick the client's approval and file (or amend).

## Run it

In the folder you unzipped it to:

```
cd aatax-api-test-app
node server.js
```

Open http://localhost:4400. To use another port: `PORT=4500 node server.js` (macOS, Linux),
or `$env:PORT=4500; node server.js` (Windows PowerShell).

## Settings

Settings (top right) holds the AATAX API base (sandbox: `https://api.dev.aatax.ai/api/v1/ext`),
the key and the acting user. Pasting a new key replaces the saved one; the page
only ever sees its first characters.

## Getting a key

Sign in to AATAX's sandbox (https://agent.dev.aatax.ai) as a practice admin, make a
key under Practice → API, and paste it into Settings. HMRC's sandbox figures are
canned: fine for testing the API, not for checking tax.
