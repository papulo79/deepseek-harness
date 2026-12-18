/** Browser-session authentication for the Host Connection carrier. */

import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { BROWSER_DEVICE_HINTS, readBrowserDeviceDetails } from '@deepseek-ai/dsh-device-hub/identity'
import type { BrowserDeviceKind, DeviceId, DeviceLogin } from '@deepseek-ai/dsh-device-hub/types'
import type { PeerId } from '@deepseek-ai/dsh-typert-protocol'
import { CONNECT_PATH } from '@deepseek-ai/dsh-client-connection'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { ConnectionInteractions } from './types.ts'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import type { CredentialProvider, CredentialRecord } from '@deepseek-ai/dsh-credentials'
import type {
  ConnectionIndexRequest,
  ConnectionIndexResponse,
  ConnectionTrustRequest,
} from './types.ts'

const AUTH_RECORD_KEY = credentialKey('client-connection', 'browser-session')
const DAY_MILLISECONDS = 24 * 60 * 60 * 1000
const SECRET_BYTES = 32
const TOKEN_QUERY = 'token'
const COOKIE_PREFIX = 'dsh-auth-'
/** Exactly the names `cookieName` generates: the prefix and an unpadded base64url SHA-256 digest. */
const GENERATED_COOKIE_NAME = new RegExp(`^${COOKIE_PREFIX}[A-Za-z0-9_-]{43}$`, 'u')
/**
 * Other authorities' cookies a browser sign-in leaves in place. Browsers send one hostname's
 * cookies to every port. Retaining at most sixteen other sign-ins leaves room for
 * application cookies under Node's default 16KiB request-header limit.
 */
const RETAINED_OTHER_COOKIES = 16
const COOKIE_PAYLOAD_VERSION = 1
const BROWSER_NONCE_BYTES = 16
const STORED_SECRET_VERSION = 1
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]*$/
const PROCESS_LAUNCH_TOKENS = new WeakMap<object, string>()
const PROCESS_PAIRING_PINS = new WeakMap<object, string>()
const PROCESS_PAIRING_BUDGETS = new WeakMap<object, { failures: number }>()
const PAIRING_PIN_DIGITS = 6
const PAIRING_PIN_LIMIT = 10 ** PAIRING_PIN_DIGITS

/** Resolved LAN pairing policy; each field carries its effective value. */
export interface BrowserPairingPolicy {
  /** Authorities whose unauthenticated browsers receive the pairing page. */
  readonly authorities: readonly string[]
  /** Failed submissions from one peer address before that address is locked out. */
  readonly maxFailedAttempts: number
  /** Milliseconds one locked peer address stays rejected. */
  readonly lockoutMilliseconds: number
  /** Failed submissions from every peer together before pairing stops until the process exits. */
  readonly maxTotalFailedAttempts: number
}

/** Process-local LAN pairing facts the Web runtime announces. */
export interface BrowserPairing {
  /** Six digits accepted by the pairing route until this process stops. */
  readonly pin: string
}

interface PairingAttempts {
  failures: number
  /** Absolute lock expiry in milliseconds; zero while the peer is not locked. */
  lockedUntil: number
}

interface StoredSecretPayload {
  readonly version: typeof STORED_SECRET_VERSION
  readonly secret: string
}

interface CookieDates {
  readonly authority: string
  readonly issuedAt: number
  readonly expiresAt: number
}

interface BrowserCookiePayload extends CookieDates {
  readonly version: typeof COOKIE_PAYLOAD_VERSION
  readonly deviceKind: BrowserDeviceKind
  readonly nonce: string
  readonly loginAt?: number
}

/** Verified login and its provisional directory identity until the browser reports its profile. */
export interface BrowserSessionCredential extends CookieDates {
  readonly version: typeof COOKIE_PAYLOAD_VERSION
  readonly deviceId: DeviceId
  readonly deviceKind: BrowserDeviceKind
  readonly fingerprint: string
  /** Original host-side issuance time in Unix milliseconds, when recorded by the signed Cookie. */
  readonly loginAt?: number
}

/** Verified credential and device history available at successful Cookie admission. */
export type AdmittedBrowserCredential = BrowserSessionCredential & Pick<DeviceLogin, 'lastKnownDeviceId'>

/** Device history belongs to a login whose revocation state has been checked. */
export type BrowserLoginAdmission =
  | { readonly state: 'allowed'; readonly lastKnownDeviceId?: DeviceId }
  | { readonly state: 'revoked' | 'unavailable' }

/** Token consults the recovered ledger on every protected admission and before releasing a new Cookie. */
export interface BrowserLoginLedger {
  /**
   * Resolve a verified Cookie, including any outstanding logout on first access.
   * @param credential - unexpired credential verified for this request's authority.
   * @returns synchronous access decision for the current request.
   */
  admit(credential: BrowserSessionCredential): BrowserLoginAdmission
  /**
   * Check whether the proposed login may be issued or renewed.
   * @param credential - signed login identity proposed for issuance.
   * @returns admission after checking for concurrent logout.
   */
  issue(credential: BrowserSessionCredential): Promise<BrowserLoginAdmission>
}

interface ApiCookiePayload extends CookieDates {
  readonly version: 2
  readonly id: PeerId
}

type CookiePayload = BrowserCookiePayload | ApiCookiePayload

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function encodeBase64Url(value: Uint8Array): string {
  return Buffer.from(value).toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '')
}

function decodeBase64Url(value: string): Buffer | undefined {
  if (!BASE64URL_PATTERN.test(value) || value.length % 4 === 1) return undefined
  const padding = '='.repeat((4 - value.length % 4) % 4)
  const decoded = Buffer.from(value.replaceAll('-', '+').replaceAll('_', '/') + padding, 'base64')
  return encodeBase64Url(decoded) === value ? decoded : undefined
}

function processLaunchToken(owner: object): string {
  const existing = PROCESS_LAUNCH_TOKENS.get(owner)
  if (existing !== undefined) return existing
  const created = encodeBase64Url(randomBytes(SECRET_BYTES))
  PROCESS_LAUNCH_TOKENS.set(owner, created)
  return created
}

/**
 * The process's pairing PIN. Keyed by the root application context so a
 * Token hot reload keeps the PIN the operator already read, while a new
 * process mints a different one.
 */
function processPairingPin(owner: object): string {
  const existing = PROCESS_PAIRING_PINS.get(owner)
  if (existing !== undefined) return existing
  const created = randomInt(0, PAIRING_PIN_LIMIT).toString().padStart(PAIRING_PIN_DIGITS, '0')
  PROCESS_PAIRING_PINS.set(owner, created)
  return created
}

/**
 * The process's spent pairing guesses. Keyed like the PIN so a Token hot
 * reload cannot hand an attacker a fresh budget for a PIN the operator already
 * read; the count survives until the process exits.
 */
function processPairingBudget(owner: object): { failures: number } {
  const existing = PROCESS_PAIRING_BUDGETS.get(owner)
  if (existing !== undefined) return existing
  const created = { failures: 0 }
  PROCESS_PAIRING_BUDGETS.set(owner, created)
  return created
}

function header(
  headers: ConnectionTrustRequest['headers'],
  name: string,
): string | undefined {
  if (headers instanceof Headers) return headers.get(name) ?? undefined
  const value = headers[name]
  return typeof value === 'string' ? value : undefined
}

/**
 * Normalized URL of a bare authority under the listener scheme.
 * @param authority - `host` or `host:port` text.
 * @param protocol - listener protocol controlling default-port normalization.
 * @returns parsed authority, or undefined when unparsable.
 */
function parseAuthority(authority: string, protocol: 'http:' | 'https:'): URL | undefined {
  try {
    return new URL(`${protocol}//${authority}`)
  } catch {
    return undefined
  }
}

/**
 * Canonical configured authority text, preserving an explicit default port.
 * @param entry - configured authority text.
 * @param entryUrl - parsed configured authority.
 * @returns canonical text used for comparison.
 */
function canonicalAuthority(entry: string, entryUrl: URL): string {
  const port = entryUrl.port !== ''
    ? entryUrl.port
    : new URL(`${entryUrl.protocol === 'http:' ? 'https:' : 'http:'}//${entry}`).port
  return port === '' ? entryUrl.hostname : `${entryUrl.hostname}:${port}`
}

/**
 * Whether a request authority matches one configured authority, with the
 * same port rules the Connection Host/Origin fence uses.
 * @param authority - request `Host` value.
 * @param configured - pairing authorities.
 * @param protocol - listener protocol.
 * @returns true when the authority matches a configured entry.
 */
function isConfiguredAuthority(
  authority: string,
  configured: readonly string[],
  protocol: 'http:' | 'https:',
): boolean {
  const authorityUrl = parseAuthority(authority, protocol)
  if (authorityUrl === undefined) return false
  return configured.some((entry) => {
    const entryUrl = parseAuthority(entry, protocol)
    if (entryUrl === undefined) return false
    return canonicalAuthority(entry, entryUrl) === entryUrl.hostname
      ? entryUrl.hostname === authorityUrl.hostname
      : entryUrl.host === authorityUrl.host
  })
}

/**
 * The LAN pairing form. It carries no PIN and no token: the operator reads the
 * PIN from the host's console and types it here.
 */
const PAIRING_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>dsh web pairing</title>
</head>
<body>
<main>
<h1>Pair this device</h1>
<p>Enter the six-digit PIN printed by dsh web on the host computer.</p>
<form method="post" action="./pair">
<label for="pin">PIN</label>
<input id="pin" name="pin" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required>
<button type="submit">Pair</button>
</form>
</main>
</body>
</html>
`

/**
 * Build the directory entry when a verified browser login is admitted.
 * @param browser - verified login credential and its provisional device ID.
 * @param request - carrier supplying display hints for the current browser.
 * @param secure - whether the receiving listener uses TLS.
 * @returns the signed-in device with the display details advertised by this request.
 */
export function browserDeviceIdentity(
  browser: AdmittedBrowserCredential, request: ConnectionTrustRequest, secure: boolean,
): DeviceLogin {
  const { model, ...details } = readBrowserDeviceDetails(request.headers)
  return {
    ...details,
    id: browser.deviceId, kind: browser.deviceKind, secure,
    ...(browser.lastKnownDeviceId === undefined ? {} : { lastKnownDeviceId: browser.lastKnownDeviceId }),
    ...(details.platform === 'android' && model !== undefined ? { model } : {}),
    ...browser.loginAt === undefined ? {} : { loginAt: browser.loginAt },
  }
}

/** Protocol-scoped cookie audience; HTTP retains its existing authority-only spelling. */
function requestAudience(headers: ConnectionTrustRequest['headers'], secure: boolean): string | undefined {
  const host = header(headers, 'host')
  if (!host || /[\s/\\?#@]/u.test(host)) return undefined
  try {
    const url = new URL(`${secure ? 'https:' : 'http:'}//${host}`)
    return secure ? url.origin : url.host
  } catch {
    return undefined
  }
}

function canonicalSecret(value: unknown): Buffer | undefined {
  if (typeof value !== 'string') return undefined
  const decoded = decodeBase64Url(value)
  if (decoded === undefined || decoded.byteLength !== SECRET_BYTES) return undefined
  return decoded
}

function storedSecret(record: CredentialRecord | undefined): Buffer | undefined {
  if (record === undefined) return undefined
  if (record.kind !== 'grant' || !isRecord(record.payload)
    || record.payload.version !== STORED_SECRET_VERSION) {
    throw new Error('host-authentication-token: browser-session credential record has an unsupported format')
  }
  const secret = canonicalSecret(record.payload.secret)
  if (secret === undefined) {
    throw new Error('host-authentication-token: browser-session credential record has an invalid secret')
  }
  return secret
}

function tokenMatches(actual: string, expected: string): boolean {
  const actualBytes = Buffer.from(actual, 'utf8')
  const expectedBytes = Buffer.from(expected, 'utf8')
  return actualBytes.byteLength === expectedBytes.byteLength && timingSafeEqual(actualBytes, expectedBytes)
}

function cookieName(authority: string): string {
  return COOKIE_PREFIX + encodeBase64Url(createHash('sha256').update(authority).digest())
}

/** Split a Cookie header into name and value pairs without implementing general Cookie decoding. */
function cookiePairs(headerValue: string): [name: string, value: string][] {
  const pairs: [string, string][] = []
  for (const segment of headerValue.split(';')) {
    const at = segment.indexOf('=')
    if (at !== -1) pairs.push([segment.slice(0, at).trim(), segment.slice(at + 1).trim()])
  }
  return pairs
}

/** Read the exact generated cookie; the first pair of that name wins. */
function cookieValue(headerValue: string, name: string): string | undefined {
  return cookiePairs(headerValue).find(([candidate]) => candidate === name)?.[1]
}

/**
 * Issue time a cookie value claims, read without checking its signature: another Harness home
 * signs with a secret this process does not hold. The result only orders cookies for expiry and
 * never authenticates. An unreadable value counts as issued at time zero.
 */
function claimedIssuedAt(value: string): number {
  const body = decodeBase64Url(value.split('.')[1] ?? '')
  if (body === undefined) return 0
  try {
    const decoded: unknown = JSON.parse(body.toString('utf8'))
    return isRecord(decoded) && typeof decoded.issuedAt === 'number' && Number.isSafeInteger(decoded.issuedAt)
      ? decoded.issuedAt
      : 0
  } catch {
    return 0
  }
}

/**
 * Select the other authorities' cookies a sign-in expires: every generated-name cookie in the
 * request except `ownName` and the `RETAINED_OTHER_COOKIES` with the latest claimed issue time.
 * Equal times keep request order.
 */
function supersededCookieNames(headerValue: string | undefined, ownName: string): string[] {
  if (headerValue === undefined) return []
  const issued = new Map<string, number>()
  for (const [name, value] of cookiePairs(headerValue)) {
    if (name !== ownName && GENERATED_COOKIE_NAME.test(name)) issued.set(name, claimedIssuedAt(value))
  }
  return [...issued]
    .sort(([, left], [, right]) => right - left)
    .slice(RETAINED_OTHER_COOKIES)
    .map(([name]) => name)
}

/**
 * Serialize the fixed browser-session attributes; generated names and values are cookie-safe
 * base64url. An empty value with a zero lifetime makes the browser delete the cookie of that name.
 */
function sessionCookie(
  name: string,
  value: string,
  expiresAt: number,
  maxAgeSeconds: number,
  secure: boolean,
): string {
  const attributes = `${name}=${value}; Max-Age=${String(maxAgeSeconds)}; Path=/; Expires=${new Date(expiresAt).toUTCString()}; HttpOnly; SameSite=Strict`
  return secure ? `${attributes}; Secure` : attributes
}

function signature(secret: Buffer, body: string): Buffer {
  return createHmac('sha256', secret).update(body).digest()
}

function encodeCookie(payload: CookiePayload, secret: Buffer): string {
  const body = encodeBase64Url(Buffer.from(JSON.stringify(payload), 'utf8'))
  return `v${payload.version}.${body}.${encodeBase64Url(signature(secret, body))}`
}

function decodeCookie(value: string, secret: Buffer): CookiePayload | undefined {
  const parts = value.split('.')
  const [version, body, encodedSignature] = parts
  if (parts.length !== 3 || (version !== 'v1' && version !== 'v2') || body === undefined || encodedSignature === undefined) {
    return undefined
  }
  const actualSignature = decodeBase64Url(encodedSignature)
  if (actualSignature === undefined) return undefined
  const expectedSignature = signature(secret, body)
  if (actualSignature.byteLength !== expectedSignature.byteLength
    || !timingSafeEqual(actualSignature, expectedSignature)) return undefined
  let decoded: unknown
  try {
    const bodyBytes = decodeBase64Url(body)
    if (bodyBytes === undefined) return undefined
    decoded = JSON.parse(bodyBytes.toString('utf8'))
  } catch {
    return undefined
  }
  if (!isRecord(decoded)
    || (decoded.version !== COOKIE_PAYLOAD_VERSION && decoded.version !== 2)
    || version !== `v${decoded.version}`
    || typeof decoded.authority !== 'string'
    || typeof decoded.issuedAt !== 'number' || !Number.isSafeInteger(decoded.issuedAt)
    || typeof decoded.expiresAt !== 'number' || !Number.isSafeInteger(decoded.expiresAt)) return undefined
  const payload = { authority: decoded.authority, issuedAt: decoded.issuedAt, expiresAt: decoded.expiresAt }
  if (decoded.version === COOKIE_PAYLOAD_VERSION) {
    const deviceKind = decoded.deviceKind === undefined ? 'unknown' : decoded.deviceKind
    if (deviceKind !== 'browser' && deviceKind !== 'phone' && deviceKind !== 'desktop' && deviceKind !== 'unknown') return undefined
    if (decoded.nonce !== undefined && (typeof decoded.nonce !== 'string' || decodeBase64Url(decoded.nonce)?.byteLength !== BROWSER_NONCE_BYTES)) return undefined
    const loginAt = decoded.loginAt
    if (loginAt !== undefined && (typeof loginAt !== 'number' || !Number.isSafeInteger(loginAt) || loginAt < 0)) return undefined
    // Renewals of the same legacy cookie must agree even when several tabs exchange it at once.
    const nonce = decoded.nonce ?? encodeBase64Url(createHash('sha256').update('dsh-host-authentication-token/legacy-nonce\0')
      .update(actualSignature).digest().subarray(0, BROWSER_NONCE_BYTES))
    return { version: COOKIE_PAYLOAD_VERSION, ...payload, deviceKind, nonce, ...loginAt === undefined ? {} : { loginAt } }
  }
  if (typeof decoded.id !== 'string' || decoded.id.length === 0) return undefined
  return { version: 2, ...payload, id: decoded.id as PeerId }
}

async function initializeSecret(credentials: CredentialProvider): Promise<Buffer> {
  const generated: StoredSecretPayload = {
    version: STORED_SECRET_VERSION,
    secret: encodeBase64Url(randomBytes(SECRET_BYTES)),
  }
  const record = await credentials.modifyRecord(AUTH_RECORD_KEY, (current) => {
    if (current !== undefined) {
      storedSecret(current)
      return Promise.resolve(undefined)
    }
    return Promise.resolve({ kind: 'grant', payload: generated })
  })
  const secret = storedSecret(record)
  if (secret === undefined) {
    throw new Error('host-authentication-token: browser-session credential record was not created')
  }
  return secret
}

/**
 * Process launch-token exchange and persistent signed-cookie verification.
 * The Token plugin loads the credential provider's signing secret during activation
 * and retains it for synchronous request authentication.
 */
export class BrowserAuth {
  private readonly launchToken: string
  private readonly maxAgeMilliseconds: number
  private readonly pairingState: {
    policy: BrowserPairingPolicy
    pin: string
    budget: { failures: number }
  } | undefined
  private readonly pairingAttempts = new Map<string, PairingAttempts>()

  private ledger?: BrowserLoginLedger

  private constructor(
    processOwner: object,
    private readonly secret: Buffer,
    maxAgeDays: number,
    policy: BrowserPairingPolicy | undefined,
  ) {
    this.launchToken = processLaunchToken(processOwner)
    this.maxAgeMilliseconds = maxAgeDays * DAY_MILLISECONDS
    if (!Number.isSafeInteger(this.maxAgeMilliseconds)
      || !Number.isSafeInteger(Date.now() + this.maxAgeMilliseconds)) {
      throw new Error('host-authentication-token: cookieMaxAgeDays exceeds the safe timestamp range')
    }
    this.pairingState = policy === undefined
      ? undefined
      : { policy, pin: processPairingPin(processOwner), budget: processPairingBudget(processOwner) }
  }

  /**
   * Initialize browser authentication and create its durable signing secret
   * when this Harness home has none.
   * @param processOwner - root application context retaining one token across Token plugin reloads.
   * @param credentials - persistent credential provider for the Web profile.
   * @param maxAgeDays - positive absolute browser-cookie lifetime in days.
   * @param pairing - resolved LAN pairing policy; omitted when no pairing authority is configured.
   * @returns initialized authentication owner with the process owner's launch token.
   */
  static async create(
    processOwner: object,
    credentials: CredentialProvider,
    maxAgeDays: number,
    pairing?: BrowserPairingPolicy,
  ): Promise<BrowserAuth> {
    const policy = pairing === undefined || pairing.authorities.length === 0 ? undefined : pairing
    return new BrowserAuth(processOwner, await initializeSecret(credentials), maxAgeDays, policy)
  }

  /** Process-local LAN pairing facts, or undefined when no pairing authority is configured. */
  get pairing(): BrowserPairing | undefined {
    return this.pairingState === undefined ? undefined : { pin: this.pairingState.pin }
  }

  /**
   * Whether the process-wide pairing budget is spent, so every further
   * submission answers 429 until the process restarts.
   * @returns true when no further PIN submissions can succeed in this process.
   */
  get pairingBudgetExhausted(): boolean {
    const pairing = this.pairingState
    return pairing !== undefined && pairing.budget.failures >= pairing.policy.maxTotalFailedAttempts
  }

  /**
   * Load Token's logout decisions for this signing key before registering request handlers.
   * @param open - opens a ledger scoped to a non-secret fingerprint of this signing key.
   * @returns the active ledger for this Token instance.
   */
  async manageLogins<T extends BrowserLoginLedger>(open: (realm: string) => Promise<T>): Promise<T> {
    const ledger = await open(encodeBase64Url(signature(this.secret, 'dsh-host-authentication-token/login-realm')))
    this.ledger = ledger
    return ledger
  }

  /**
   * Add this process's launch token to the caller's application URL.
   * @param baseUrl - clean browser URL whose authority and mount are preserved.
   * @returns the same URL carrying the process token as its sole authentication input.
   */
  authenticatedUrl(baseUrl: string): string {
    const url = new URL(baseUrl)
    url.searchParams.set(TOKEN_QUERY, this.launchToken)
    return url.href
  }

  /**
   * Authenticate an index request. A valid root query token mints the cookie
   * and renews an existing browser login for this authority. It redirects to
   * the directory-relative clean `./`; a valid cookie lets
   * the caller serve the index. Pending verification returns 503 and invalid
   * credentials return 401. The minting response also expires the other authorities'
   * generated-name cookies its request carries, except the
   * `RETAINED_OTHER_COOKIES` with the latest claimed issue time, so one
   * browser's `Cookie` header stays bounded.
   * @param req - incoming root or configured-index request.
   * @param res - response owned when this method returns false.
   * @param secure - whether the listener receiving this request serves TLS; the
   * minted cookie carries `Secure` when it does. Only that listener's own
   * protocol decides, never a `publicUrl` announcement or a forwarded header:
   * those describe a hop this process does not terminate.
   * @returns true only when the caller may serve index.html. A token exchange completes after its logout check.
   */
  authorizeIndex(
    req: ConnectionIndexRequest, res: ConnectionIndexResponse, secure = false,
  ): boolean | Promise<boolean> {
    /* v8 ignore next -- node:http always supplies url on server requests. */
    const url = new URL(req.url ?? '/', 'http://dsh.invalid')
    const tokens = url.searchParams.getAll(TOKEN_QUERY)
    if (tokens.length && (req.method !== 'GET' || url.pathname !== '/')) {
      this.writeUnauthorized(req, res)
      return false
    }
    const browser = this.verifiedBrowser(req, secure)
    if (browser?.state === 'unavailable') return this.writeUnavailable(req, res)
    const authority = requestAudience(req.headers, secure)
    if (authority !== undefined && tokens.length === 1 && tokenMatches(tokens.join(''), this.launchToken)) {
      const renewal = browser?.state === 'allowed' ? browser : undefined
      return this.exchange(req, res, secure, authority, renewal)
    }
    if (browser?.state === 'allowed') {
      if (!tokens.length) return true
      res.writeHead(303, { 'cache-control': 'no-store', 'location': './', 'referrer-policy': 'no-referrer' })
      res.end()
      return false
    }
    this.writeUnauthorized(req, res)
    return false
  }

  /**
   * Write the minimal LAN pairing form for an unauthenticated request on a
   * configured pairing authority.
   * @param req - request carrying the Host header and method.
   * @param res - response owned when this method returns false.
   * @param secure - whether the receiving listener serves TLS.
   * @returns true when this method wrote the pairing page.
   */
  servePairingPage(
    req: ConnectionIndexRequest,
    res: ConnectionIndexResponse,
    secure = false,
  ): boolean {
    if (req.method !== 'GET' || !this.isPairingAuthority(req, secure)) return false
    this.writePairingPage(res)
    return true
  }

  /**
   * Exchange one submitted LAN pairing PIN for the browser-session cookie. A
   * peer address locked by earlier failures receives 429 without a PIN check;
   * a wrong PIN extends that peer's failure streak; the correct PIN clears the
   * streak and mints the same authority-bound cookie as the token exchange.
   * A process-wide budget bounds the guesses every peer together may spend, so
   * a fresh source address resets the streak but not the budget: once it is
   * spent, the correct PIN is refused too and only a process restart reopens
   * pairing. The caller MUST apply Connection's Host/Origin trust fence first:
   * this method admits any authority the policy names, and the fence is what
   * stops a cross-site page from spending a peer's attempt budget. The
   * registered `/pair` route is the only caller.
   * @param req - pairing request facts including the TCP peer address.
   * @param pin - submitted six-digit PIN.
   * @param res - response this exchange owns for every outcome.
   * @param secure - whether the receiving listener serves TLS.
   * @returns false, or the pending logout check for an exchanged PIN.
   */
  authorizePairing(
    req: ConnectionIndexRequest,
    pin: string,
    res: ConnectionIndexResponse,
    secure = false,
  ): false | Promise<false> {
    const pairing = this.pairingState
    const authority = requestAudience(req.headers, secure)
    const peer = req.peerAddress
    if (pairing === undefined || peer === undefined
      || authority === undefined || !this.isPairingAuthority(req, secure)) {
      this.writePairingRejection(res, 401)
      return false
    }
    if (pairing.budget.failures >= pairing.policy.maxTotalFailedAttempts) {
      this.writePairingRejection(res, 429)
      return false
    }
    const attempts = this.pairingAttempts.get(peer)
    if (attempts !== undefined && attempts.lockedUntil > Date.now()) {
      this.writePairingRejection(res, 429)
      return false
    }
    // A served lock is spent: the next window starts from zero.
    if (attempts !== undefined && attempts.lockedUntil !== 0) this.pairingAttempts.delete(peer)
    if (tokenMatches(pin, pairing.pin)) {
      this.pairingAttempts.delete(peer)
      return this.exchange(req, res, secure, authority, undefined)
    }
    const failures = (this.pairingAttempts.get(peer)?.failures ?? 0) + 1
    pairing.budget.failures += 1
    this.pairingAttempts.set(peer, {
      failures,
      lockedUntil: failures >= pairing.policy.maxFailedAttempts
        ? Date.now() + pairing.policy.lockoutMilliseconds
        : 0,
    })
    this.writePairingRejection(res, 401)
    return false
  }

  private exchange(
    req: ConnectionIndexRequest, res: ConnectionIndexResponse, secure: boolean, authority: string,
    renewal: { readonly nonce: string; readonly credential: BrowserSessionCredential } | undefined,
  ): false | Promise<false> {
    const issuedAt = Date.now()
    const loginAt = renewal === undefined ? issuedAt : renewal.credential.loginAt
    const payload: BrowserCookiePayload = {
      version: COOKIE_PAYLOAD_VERSION, deviceKind: readBrowserDeviceDetails(req.headers).kind,
      nonce: renewal?.nonce ?? encodeBase64Url(randomBytes(BROWSER_NONCE_BYTES)),
      ...loginAt === undefined ? {} : { loginAt },
      authority, issuedAt, expiresAt: issuedAt + this.maxAgeMilliseconds,
    }
    const send = (): false => {
      const value = encodeCookie(payload, this.secret)
      const name = cookieName(authority)
      const minted = sessionCookie(name, value, payload.expiresAt, Math.floor(this.maxAgeMilliseconds / 1000), secure)
      const superseded = supersededCookieNames(header(req.headers, 'cookie'), name)
        .map(other => sessionCookie(other, '', 0, 0, secure))
      res.writeHead(303, {
        'accept-ch': BROWSER_DEVICE_HINTS,
        'cache-control': 'no-store',
        'location': './',
        'referrer-policy': 'no-referrer',
        // A lone cookie stays one string for callers that read a single Set-Cookie value.
        'set-cookie': superseded.length === 0 ? minted : [minted, ...superseded],
      })
      res.end()
      return false
    }
    const ledger = this.ledger
    if (!ledger) return send()
    const credential = this.credential(payload)
    return ledger.issue(credential).then((issued) => {
      if (req.signal?.aborted || req.socket?.destroyed) return false
      const admission = issued.state === 'allowed' ? ledger.admit(credential) : issued
      if (admission.state === 'allowed') return send()
      if (admission.state === 'unavailable') return this.writeUnavailable(req, res)
      // A valid launch token can start a fresh login when logout wins the race with renewal.
      if (renewal !== undefined) return this.exchange(req, res, secure, authority, undefined)
      this.writeUnauthorized(req, res)
      return false
    })
  }

  /**
   * Exchange the launch token for an independent API operator; omitted interactions default to none.
   * @param req - trusted GET request on /connect with at most one interactions declaration.
   * @param res - response owned to completion, redirecting to the API mux on success.
   * @param secure - whether the receiving listener serves TLS.
   * @param publish - synchronously create the operator before exposing its signed credential.
   */
  authorizeConnect(
    req: ConnectionIndexRequest,
    res: ConnectionIndexResponse,
    secure: boolean,
    publish: (interactions: ConnectionInteractions) => PeerId,
  ): void {
    const url = new URL(req.url ?? '/', 'http://dsh.invalid')
    const declarations = url.searchParams.getAll('interactions')
    const interactions = declarations[0] ?? 'none'
    if (declarations.length > 1 || (interactions !== 'answer' && interactions !== 'none')) {
      res.writeHead(400, { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' })
      res.end('interactions must be declared once as answer or none\n')
      return
    }
    const tokens = url.searchParams.getAll(TOKEN_QUERY)
    const authority = requestAudience(req.headers, secure)
    if (req.method !== 'GET' || url.pathname !== CONNECT_PATH || tokens.length !== 1
      || authority === undefined || !tokenMatches(tokens.join(''), this.launchToken)) {
      this.writeUnauthorized(req, res)
      return
    }
    const issuedAt = Date.now()
    const expiresAt = issuedAt + this.maxAgeMilliseconds
    const id = publish(interactions)
    const value = encodeCookie({ version: 2, authority, id, issuedAt, expiresAt }, this.secret)
    res.writeHead(302, {
      'cache-control': 'no-store',
      'location': './api/remote.mux',
      'referrer-policy': 'no-referrer',
      'set-cookie': sessionCookie(
        cookieName(authority), value, expiresAt, Math.floor(this.maxAgeMilliseconds / 1000), secure,
      ),
    })
    res.end()
  }

  /**
   * Identify a browser session from its signed credential, including earlier v1 logins.
   * @param request - incoming authority and Cookie headers.
   * @param secure - whether the receiving listener uses TLS.
   * @returns the admitted login or undefined for an invalid, revoked or API credential.
   * @throws HarnessError while this login's state cannot be confirmed.
   */
  authenticateBrowser(request: ConnectionTrustRequest, secure: boolean): AdmittedBrowserCredential | undefined {
    const browser = this.verifiedBrowser(request, secure)
    if (browser?.state === 'unavailable') throw new HarnessError('Browser login temporarily unavailable.', 'TOKEN_LOGIN_UNAVAILABLE')
    return browser?.state === 'allowed' ? browser.credential : undefined
  }

  private verifiedBrowser(request: ConnectionTrustRequest, secure: boolean) {
    const payload = this.authenticate(request, secure)
    if (payload?.version !== COOKIE_PAYLOAD_VERSION) return undefined
    const credential = this.credential(payload)
    const admission = this.ledger?.admit(credential)
    if (admission && admission.state !== 'allowed') return admission
    const lastKnownDeviceId = admission?.lastKnownDeviceId
    return {
      state: 'allowed' as const, nonce: payload.nonce,
      credential: lastKnownDeviceId === undefined ? credential : { ...credential, lastKnownDeviceId },
    }
  }

  private credential(payload: BrowserCookiePayload): BrowserSessionCredential {
    const { nonce, ...browser } = payload
    const fingerprint = encodeBase64Url(signature(this.secret, `dsh-host-authentication-token/browser-login\0${browser.authority}\0${nonce}`))
    // A separate digest gives the directory a stable public ID without exposing Token's private login key.
    const digest = createHash('sha256').update('dsh-device-hub/legacy-device-id\0').update(fingerprint).digest()
    digest[6] = (digest.readUInt8(6) & 0x0f) | 0x80
    digest[8] = (digest.readUInt8(8) & 0x3f) | 0x80
    const hex = digest.toString('hex', 0, 16)
    const deviceId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}` as DeviceId
    return { ...browser, deviceId, fingerprint }
  }

  /**
   * Verify an API credential without creating or reviving its operator.
   * @param request - request headers carrying Host and Cookie.
   * @param secure - whether the receiving listener uses TLS.
   * @returns the signed operator id, or undefined for invalid, expired, or browser cookies.
   */
  authenticateApi(request: ConnectionTrustRequest, secure = false): PeerId | undefined {
    const payload = this.authenticate(request, secure)
    return payload?.version === 2 ? payload.id : undefined
  }

  private authenticate(request: ConnectionTrustRequest, secure: boolean): CookiePayload | undefined {
    const authority = requestAudience(request.headers, secure)
    const rawCookie = header(request.headers, 'cookie')
    if (authority === undefined || rawCookie === undefined) return undefined
    const value = cookieValue(rawCookie, cookieName(authority))
    if (value === undefined) return undefined
    const payload = decodeCookie(value, this.secret)
    if (payload === undefined || payload.authority !== authority) return undefined
    const now = Date.now()
    if (payload.issuedAt > now || payload.expiresAt <= now || payload.expiresAt <= payload.issuedAt
      || payload.expiresAt - payload.issuedAt > this.maxAgeMilliseconds) return undefined
    return payload
  }

  /** Whether the request Host is one this process pairs over the LAN. */
  private isPairingAuthority(request: ConnectionTrustRequest, secure = false): boolean {
    const pairing = this.pairingState
    if (pairing === undefined) return false
    const authority = header(request.headers, 'host')
    return authority !== undefined
      && isConfiguredAuthority(authority, pairing.policy.authorities, secure ? 'https:' : 'http:')
  }

  private writePairingPage(res: ConnectionIndexResponse): void {
    // No referrer policy: this page's only request is the form's own POST, and
    // under `no-referrer` browsers send that POST with the literal `Origin:
    // null` instead of this authority, which the Host/Origin fence refuses.
    res.writeHead(200, {
      'cache-control': 'no-store',
      'content-type': 'text/html; charset=utf-8',
      'x-frame-options': 'DENY',
    })
    res.end(PAIRING_PAGE)
  }

  private writePairingRejection(res: ConnectionIndexResponse, status: 401 | 429): void {
    res.writeHead(status, {
      'cache-control': 'no-store',
      'content-type': 'text/plain; charset=utf-8',
    })
    res.end(status === 429
      ? 'too many pairing attempts; wait before trying again, or restart dsh web to mint a new PIN.\n'
      : 'dsh web pairing rejected; check the PIN printed by dsh web.\n')
  }

  private writeUnauthorized(req: ConnectionIndexRequest, res: ConnectionIndexResponse): void {
    res.writeHead(401, {
      'cache-control': 'no-store',
      'content-type': 'text/plain; charset=utf-8',
    })
    res.end(req.method === 'HEAD'
      ? undefined
      : 'dsh web authentication required; reopen the URL printed by dsh web.\n')
  }

  private writeUnavailable(req: ConnectionIndexRequest, res: ConnectionIndexResponse): false {
    res.writeHead(503, { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' })
    res.end(req.method === 'HEAD' ? undefined : 'Browser login temporarily unavailable. Retry the request.\n')
    return false
  }
}
