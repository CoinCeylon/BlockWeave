# One-time pack registration

Each pack of tea can carry a second QR code, separate from the public lot passport QR. The first person to tap
"Register this pack" on that code is recorded as the pack's first registrant (their browser). Anyone else who scans the
same code later is told it was already registered, and that the pack may be copied or resold.

This does **not** prove the tea inside a pack is genuine. It records only "this code was registered first from one
browser". The wording on the page says so.

## The flow, from dispatch to scan

1. **The lot is exported.** The Exporter signs the last checkpoint on Cardano (stage `Exported`).
2. **Codes are made.** Someone with access to the server runs the generator for that lot. It creates one random code per
   pack, saves only a fingerprint (hash) of each code on the server, and writes the raw codes and QR images to a private
   folder. Nothing is stored on the blockchain.
3. **The QR goes in the pack** (inside the pack, or under a scratch-off seal). The public passport QR on the outside is
   unchanged and can be scanned any number of times.
4. **A customer scans the claim QR.** It opens `/claim#<code>`. The page only **looks**: it asks the server for the pack's
   status. Nothing is registered by opening the page.
5. **The server checks the lot.** It asks Cardano whether the lot is `Exported` (and that the lot's history checks out).
   If not, the page says the pack cannot be registered yet.
6. **The customer taps "Register this pack".** That sends a POST. The server registers the pack to this browser, once,
   and gives the browser a random device token in a cookie.
7. **Later scans.** The same browser sees "Registered to this device." Any other browser sees "Already registered on
   <date>. This pack may be copied or resold." Both link to the lot passport.

## What is stored, and where

| What | Where | Content |
|---|---|---|
| Pack records | `.data/packs/<deployment>/packs/<hash>.json` | lot, batch, creation time, **hash of the code** |
| Claim records | `.data/packs/<deployment>/claims/<hash>.json` | **hash of the code**, **hash of the device token**, time |
| Device token | the customer's browser cookie `teatrail_device` | random 256-bit value (HttpOnly, SameSite=Lax, Secure over HTTPS, about 13 months) |
| Raw pack codes and QR images | the generator's output folder (`.data/pack-sheets/...` by default) | the only place raw codes exist |

`<deployment>` is the value of `TEATRAIL_DEPLOYMENT` in chain mode, or `mock` in demo-data mode. Set
`TEATRAIL_PACKS_DIR` to put the store elsewhere (for example on a mounted volume). `.data/` is git-ignored. **Do not
publish the pack store or the output folder.** The store holds only hashes, but the output folder holds the raw codes.

There is no database and no new dependency. Each record is one small file. A claim is created with an atomic
"create this file only if it does not exist" operation, so of any number of simultaneous requests exactly one wins.
Records survive restarts. If a file is damaged the server refuses (it never treats damage as "unclaimed").

## Security notes

* Codes are 30 characters of base32 = **150 random bits** from the operating system's random source.
* The code travels in the URL **fragment** (`#...`), which browsers never send to servers, so it is not in server logs or
  Referer headers. The page sends it in a POST body. The server never logs codes or tokens.
* The device cookie is random, server-issued, and only its hash is stored. The server never uses MAC addresses, IP
  addresses or any fingerprint to recognise a device. The IP address is used only for a short in-memory rate limit.
* The claim and status routes accept POST only, small JSON bodies only, and refuse cross-site requests.
* Rate limits (per client, per minute, in memory): 8 claim attempts and 30 status looks.
* The "is the lot Exported?" check runs on the server on every look and every claim.
* **Specimen (mock) packs**: mock-mode lots live only in each browser, so the server cannot see them. A specimen pack
  carries a labelled demo stage chosen when it was generated, every screen marks it "Specimen pack", and a server running
  in live-chain mode refuses specimen packs.

## Commands

```powershell
# from app/: make 5 packs for a lot (the lot's 64-character hex name is in its /lot/<name> link)
npm run packs:generate -- --lot <64-hex> --count 5 --base-url http://<host>:3000

# tests (no network, no Cardano key needed)
npm run test:packs
```

For a real lot (chain mode) set `NEXT_PUBLIC_DATA_SOURCE=chain` and `TEATRAIL_DEPLOYMENT=...` as for the app, and the
generator will store packs under that deployment. For demo data run it without those variables (`--mock-stage Exported`
is the default).

## Demo with two phones

Use the real, exported lot on `preprod-dev` (`33883bd1...7c80`): its passport works from any device.

1. On the laptop, in `app/.env.local` set `NEXT_PUBLIC_DATA_SOURCE=chain`, `TEATRAIL_DEPLOYMENT=preprod-dev` and the
   Blockfrost key as usual. For a rehearsal over plain `http`, also set `TEATRAIL_INSECURE_COOKIE=1`
   (ignored by production builds). Without HTTPS, phones refuse the Secure cookie and would show "registered elsewhere"
   to the person who just registered.
2. `npm run dev -- -H 0.0.0.0`, then find the laptop's Wi-Fi address (for example 192.168.1.20). Both phones must be on the
   same Wi-Fi.
3. Generate packs with that address:
   `npm run packs:generate -- --lot 33883bd148945d80b46c57c3c7e31f9bad9ca4193eee13c51d8addc433157c80 --count 3 --base-url http://192.168.1.20:3000`
4. Open the generated `sheet.html` on the laptop. Phone 1 scans Pack 01: page loads, **nothing is registered**. Tap
   "Register this pack": "Registered to this device." Scan again: same message.
5. Phone 2 scans Pack 01: "Already registered on <date>. This pack may be copied or resold." Phone 2 scans Pack 02 and
   registers it. Phone 1 can still register Pack 03 and keeps one identity across packs.
6. To see "not exported yet", generate a pack for a lot that is still `Harvested`: the page says it cannot be registered yet.

A public deployment should use HTTPS (then the cookie is Secure automatically).

## Limitations

* **Storage is files on one server's disk.** It survives restarts, but a host with no durable disk (a typical serverless
  deployment) loses it. The store sits behind a small interface (`PackStore`), so a hosted database can replace it later. The
  public read-only copy planned for the demo should not offer registration, or needs a volume.
* The rate limit lives in one server's memory; it resets on restart and is not shared across servers.
* A device is "a browser on a phone/computer". Clearing cookies, using private mode, or switching browsers looks like a
  different device, and a customer can then see "already registered" for their own pack. We do not use fingerprinting by design.
* The first person to scan wins. Someone who opens a pack and registers it before the buyer does gets the registration,
  which is why the QR belongs inside the pack or under a scratch-off seal.
* A claim QR can be photographed. This detects "scanned before", not "genuine".
* A chain pack depends on Cardano being reachable at the moment of looking or claiming. If it is not, the server refuses
  and registers nothing. The first look at a lot can take several seconds.
* No admin screen: use the generator and the files. Specimen packs in mock mode link to the lot passport by name, but mock
  lots exist only in each browser, so that link can be empty on another phone.
