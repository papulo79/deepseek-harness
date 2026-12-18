# Agent Note: LAN mobile pairing for the Web GUI

Status: implemented

English | [中文](2026-09-10-lan-mobile-pairing.zh.md)

## Problem

The Web GUI is normally opened from a loopback launch URL carrying a process launch token. A phone on the same network should reach the same Host without copying that bearer credential into its address bar, history, or bookmarks. The listener still binds one concrete address and a public deployment may reach it through a proxy that preserves a named authority, so pairing cannot assume a wildcard bind or a discovered LAN address.

## Decision

`dsh web` accepts repeatable `--pairing-host` authorities, each of which must also appear in `--trusted-host`; the CLI rejects an unpaired value before any consumer activates. The Web bundle passes `ctx.webStartup.pairingHosts` as the Token plugin's `pairing.authorities`.

`host-authentication-token` owns LAN pairing because it owns the signed browser cookie and the logout ledger. With non-empty pairing authorities it mints one six-digit PIN per process, keyed by the root application context so a Token hot reload keeps a PIN the operator has already read. The plugin extends the `webserver/request` middleware: an unauthenticated `GET /` on a pairing authority whose Connection admission returns 401 receives a minimal HTML form containing no PIN; every other request continues to its route owner. Connection's Host/Origin fence runs through `ctx.connection.admit` before the page is written and through the anonymous exact `/pair` route before the exchange. The route accepts only `POST`, `application/x-www-form-urlencoded`, at most 1024 bytes, and exactly one `pin` field. A matching PIN issues the same signed, authority-bound browser cookie as the launch-token exchange through the login ledger and redirects to `./`. Five failed submissions from one peer address (`maxFailedAttempts`) lock that address out for five minutes (`lockoutMilliseconds`), receiving 429 without a PIN check; `maxTotalFailedAttempts` (default 50) failures across all peers stop pairing until the process restarts.

The Token plugin adds `pairing PIN: <pin>` as the note on its `webserver/entry-url` entry, and WebApp prints the entry as `dsh web: <url> (pairing PIN: <pin>)`. The PIN is not put in any URL or browser page.

## Verification

[`browser-auth.host.spec.ts`](../../../../packages/host/authentication-token/tests/browser-auth.host.spec.ts) pins the form, PIN exchange, per-peer lockout, the process budget, and rejection without an authority or peer address. [`plugin.host.spec.ts`](../../../../packages/host/authentication-token/tests/plugin.host.spec.ts) pins the request middleware, the anonymous `/pair` route, and the entry note. [`frontend-static.spec.ts`](../../../../packages/host/frontend-static/tests/frontend-static.spec.ts) boots the real Loader composition, serves the pairing form over HTTP, exchanges its PIN, and serves the shell with the issued cookie. [`startup.spec.ts`](../../../../packages/bundle/web-app/tests/startup.spec.ts) pins `--pairing-host` validation, and [`startup.host.spec.ts`](../../../../packages/bundle/web-app/tests/startup.host.spec.ts) pins the printed note.

## Alternatives considered

**Put the launch token in the mobile URL.** Rejected: the URL would place a process bearer credential in the phone's address bar, history, and bookmarks, so a screenshot or shared link would leak it.

**Accept a PIN on the existing token query.** Rejected: the exchange owns `GET /`, and a visible query value would be logged and bookmarked the same way. A POST form keeps the PIN out of URLs and browser history.

**Let any `trustedHosts` authority pair automatically.** Rejected: `--trusted-host` exists to serve a named deployment authority, and an operator may add one without intending it as a pairing endpoint. Pairing requires the explicit `--pairing-host` opt-in.

**Discover LAN interfaces on a wildcard bind.** Rejected: the listener still rejects wildcard addresses, and a public deployment may be reached through a named proxy authority rather than a LAN literal.

**Authenticate the phone by IP address.** Rejected: a DHCP lease is not an identity, and the peer address serves only as the throttle key.

## Consequences

Pairing adds no new authority: a valid PIN yields the same cookie the launch-token exchange already issues, and an invalid one yields 401 or 429. The PIN is memory-only and expires with the process, so a restart changes it.

The listener still adds no TLS. On an untrusted network the PIN and the session cookie travel in cleartext, so operators must restrict the port to a trusted network whether it is exposed directly or through a proxy. Peer state is a map keyed by source address and bounded by the process failure budget: every tracked peer spent at least one of those submissions. `--trusted-host` still grants no identity, and the LAN PIN flow does not change the [Host/Origin fence](2026-07-28-api-browser-trust-boundary.md) or the [browser token exchange](2026-08-24-browser-token-authentication.md).
