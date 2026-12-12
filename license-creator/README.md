# 🔑 License Creator — DEVELOPER ONLY

> ⚠️ **NEVER give this folder to a customer.** It contains the private
> key (`keys/developer-private-key.pem`). Anyone who has this key can
> create licenses for free. Keep it only on YOUR computer.

## How selling works

1. The customer installs the app and opens it. It shows an
   **activation screen** with a **Hardware ID** and a request code
   that starts with `SA-REQ.`
2. The customer sends you the request code (photo, WhatsApp, …).
3. You run the creator (below) and send back the license code
   (`SA-LIC.…`).
4. The customer pastes it into the app → the app unlocks.
   The license only works on THAT computer.

## Create a license — the easy way (GUI)

Double-click **START-LICENSE-CREATOR.bat** — a page opens in your
browser at http://localhost:4785 :

1. Paste the customer's `SA-REQ.…` code (or use the
   **Paste from clipboard** button) → the page automatically shows
   which PC the license will work on.
   **For your own computer** you don't need a code at all: the page
   detects this PC's Hardware ID by itself — click **Use this PC**.
2. Type the school name, choose the plan.
   **Add-on features:** tick **🟢 WhatsApp messages** if the customer
   bought the WhatsApp add-on — their license then unlocks WhatsApp
   sending in Settings (parents get a WhatsApp message next to
   every SMS). Leave it unticked for a normal license.
3. Click **Create License** → copy the `SA-LIC.…` code and send
   it to the customer.

Command line for your own PC: `node cli.js --thispc --name "My School" --plan lifetime`

(Or run it by hand: `node gui.js`, then open http://localhost:4785)

## Create a license — command line

```
node cli.js --request "SA-REQ.…" --name "Demo School" --plan lifetime
```

Options:

| Option       | Values                                             | Meaning                          |
|--------------|----------------------------------------------------|----------------------------------|
| `--request`  | the customer's `SA-REQ.…` code (required)          | locks the license to their PC    |
| `--name`     | customer / school name                             | shown in the app's Settings      |
| `--plan`     | `trial` · `monthly` · `yearly` · `lifetime`        | how long the license works       |
| `--days`     | number (only for `trial`, default 30)              | trial length                     |
| `--features` | comma-separated add-ons, e.g. `whatsapp,cloudSync`  | unlocks paid add-on features     |

Plans: monthly = 30 days, yearly = 365 days, lifetime = never expires.

### Add-on features

| Feature     | What it unlocks in the app                                              |
|-------------|-------------------------------------------------------------------------|
| `whatsapp`  | WhatsApp messages: every parent SMS is also sent as a WhatsApp message from the school's own WhatsApp number (Settings → WhatsApp). |
| `cloudSync` | Cloud Sync: the school can back up its whole database to the provider's cloud server, by hand ("Sync now") or automatically every 6 hours (Settings → Cloud Sync). In the GUI, tick the **☁️ Cloud Sync** checkbox next to the WhatsApp one. |

## Examples

Trial for 14 days:
```
node cli.js --request "SA-REQ.…" --name "Rokhan School" --plan trial --days 14
```

Lifetime:
```
node cli.js --request "SA-REQ.…" --name "Rokhan School" --plan lifetime
```

Lifetime **with the WhatsApp add-on**:
```
node cli.js --request "SA-REQ.…" --name "Rokhan School" --plan lifetime --features whatsapp
```

Lifetime **with WhatsApp and Cloud Sync**:
```
node cli.js --request "SA-REQ.…" --name "Rokhan School" --plan lifetime --features whatsapp,cloudSync
```
