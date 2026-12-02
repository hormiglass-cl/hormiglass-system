import 'server-only';
import {
  parseChatActionTarget, parseChatTarget, parseCrmEventsConfig, readBoundedJson, signCrmEvent, TIMEOUT_MS,
  type CrmEventsConfig, type SendDeps,
} from './crm-sender';

type Env = Record<string, string | undefined>;
type TransportDeps = Pick<SendDeps, 'fetch' | 'now'>;
export type ReopenIdentity = { contactId: string; opportunityId: string; sellerId: string };
type Failure =
  | { kind: 'not_sent'; reason: 'invalid_config' | 'invalid_input' }
  | { kind: 'transient'; httpStatus: number | null }
  | { kind: 'unknown'; httpStatus: number };
export type ReopenCheckResult = Failure | { kind: 'eligible' }
  | { kind: 'ineligible'; reason: 'contact_mismatch' | 'identity_conflict' | 'invalid_seller' | 'not_reopenable' };
export type LifecycleSendResult = Failure
  | { kind: 'accepted'; disposition: 'applied' | 'duplicate' | 'ignored_stale' }
  | { kind: 'version_gap'; expectedOpportunityVersion: number }
  | { kind: 'recoverable'; reason: 'identity_conflict' | 'invalid_seller' }
  | { kind: 'permanent'; reason: 'contact_mismatch' | 'not_reopenable' | 'event_conflict' | 'opportunity_version_conflict' };

type JsonObject = Record<string, unknown>;
const isObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const isVersion = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

function lifecycleConfig(env: Env): CrmEventsConfig | null {
  const config = parseCrmEventsConfig(env);
  return config && new URL(config.url).pathname.endsWith('/crm-events') ? config : null;
}

// JSON.parse alone would accept contradictory duplicate fields (last one wins).
// Scan only top-level keys after validating JSON syntax; nested metadata is never used.
function parseObject(text: string): JsonObject | null {
  const object: unknown = JSON.parse(text);
  if (!isObject(object)) return null;
  const keys = new Set<string>();
  let depth = 0;
  for (const [token, key, colon] of text.matchAll(/("(?:[^"\\]|\\.)*")(\s*:)?|[{}\[\]]/g)) {
    if (key) {
      if (depth === 1 && colon) {
        const name: string = JSON.parse(key);
        if (keys.has(name)) return null;
        keys.add(name);
      }
    } else {
      depth += token === '{' || token === '[' ? 1 : -1;
    }
  }
  return object;
}

// No use of the legacy retry loop: 503 can mean a missing predecessor.
async function postOnce(config: CrmEventsConfig, body: string, deps: TransportDeps) {
  let httpStatus: number | null = null;
  try {
    const timestamp = String(Math.floor((deps.now ?? Date.now)() / 1000));
    const response = await (deps.fetch ?? fetch)(config.url, {
      method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json', 'X-CRM-Timestamp': timestamp,
        'X-CRM-Signature': signCrmEvent(config.secret, timestamp, body) },
      body,
    });
    httpStatus = response.status;
    const data = await readBoundedJson(response, undefined,
      bytes => parseObject(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
    return { httpStatus, data };
  } catch {
    // Know the status even if consuming the body failed. In particular a 503
    // without a readable body cannot safely be treated as ordinary availability.
    return { httpStatus, data: null };
  }
}

function unrecognized(httpStatus: number | null, data: JsonObject | null, allowEventId = false): Failure {
  if (httpStatus === null) return { kind: 'transient', httpStatus };
  const mentionsGap = data && (data.error === 'opportunity_version_gap' || Object.hasOwn(data, 'expected_opportunity_version'));
  const unavailable = data && !Object.hasOwn(data, 'result') && !Object.hasOwn(data, 'eligible') &&
    Object.keys(data).every(key => key === 'error' || (allowEventId && key === 'event_id')) &&
    (data.error === 'receiver_unavailable' || data.error === 'persistence_unavailable' || data.error === 'lifecycle_busy');
  if (!mentionsGap && httpStatus >= 500 && httpStatus <= 599 && (httpStatus !== 503 || unavailable))
    return { kind: 'transient', httpStatus };
  return { kind: 'unknown', httpStatus };
}

export async function checkOpportunityReopen(env: Env, identity: ReopenIdentity, deps: TransportDeps = {}): Promise<ReopenCheckResult> {
  const config = lifecycleConfig(env);
  if (!config) return { kind: 'not_sent', reason: 'invalid_config' };
  const { contactId, opportunityId, sellerId } = identity;
  if (!parseChatActionTarget({ contact_id: contactId }) || !parseChatTarget({ opportunity_id: opportunityId }) ||
      !parseChatTarget({ opportunity_id: sellerId })) return { kind: 'not_sent', reason: 'invalid_input' };
  const body = JSON.stringify({ schema_version: 1, protocol_revision: '1.3', type: 'opportunity.reopen_check',
    data: { contact_id: contactId, crm_opportunity_id: opportunityId, crm_seller_id: sellerId } });
  const { httpStatus, data } = await postOnce(config, body, deps);
  if (httpStatus === 200 && data) {
    const { eligible, error } = data;
    const fieldCount = Object.keys(data).length;
    if (eligible === true && fieldCount === 1) return { kind: 'eligible' };
    if (eligible === false && fieldCount === 2 && (
      error === 'contact_mismatch' || error === 'identity_conflict' || error === 'invalid_seller' || error === 'not_reopenable'
    )) return { kind: 'ineligible', reason: error };
  }
  return unrecognized(httpStatus, data);
}

function eventIdentity(body: string): { eventId: string; version: number } | null {
  let event: JsonObject | null;
  try { event = parseObject(body); } catch { return null; }
  if (!event || event.schema_version !== 1 || event.protocol_revision !== '1.3' || Object.hasOwn(event, 'contact_id') ||
      typeof event.event_id !== 'string' || !event.event_id || !isObject(event.data)) return null;
  const { type, data } = event;
  if (type !== 'opportunity.quote_sent' && type !== 'opportunity.closed' && type !== 'opportunity.reopened') return null;
  if (!parseChatActionTarget({ contact_id: data.contact_id }) || !isVersion(data.opportunity_version)) return null;
  return { eventId: event.event_id, version: data.opportunity_version };
}

export async function sendLifecycleEvent(env: Env, body: string, deps: TransportDeps = {}): Promise<LifecycleSendResult> {
  const config = lifecycleConfig(env);
  if (!config) return { kind: 'not_sent', reason: 'invalid_config' };
  // Inspect only the fields needed to guard this transport and correlate the reply.
  // The persisted body, not this projection, is signed and sent verbatim.
  const event = eventIdentity(body);
  if (!event) return { kind: 'not_sent', reason: 'invalid_input' };
  const { httpStatus, data } = await postOnce(config, body, deps);
  if (!data || Object.hasOwn(data, 'event_id') && data.event_id !== event.eventId) return unrecognized(httpStatus, null);
  const { result, error, expected_opportunity_version: expected } = data;
  // The bot echoes the event_id and the consumed opportunity_version; any other echo is not this event's receipt.
  if (httpStatus === 200 && Object.keys(data).every(key => key === 'result' || key === 'event_id' || key === 'opportunity_version') &&
    (!Object.hasOwn(data, 'opportunity_version') || data.opportunity_version === event.version) &&
    (result === 'applied' || result === 'duplicate' || result === 'ignored_stale')) return { kind: 'accepted', disposition: result };
  if (!Object.hasOwn(data, 'result') && !Object.hasOwn(data, 'eligible')) {
    if (httpStatus === 503 && error === 'opportunity_version_gap' && isVersion(expected) && expected < event.version)
      return { kind: 'version_gap', expectedOpportunityVersion: expected };
    if (!Object.hasOwn(data, 'expected_opportunity_version')) {
      if (httpStatus === 409 && error === 'identity_conflict' || httpStatus === 422 && error === 'invalid_seller')
        return { kind: 'recoverable', reason: error };
      if (httpStatus === 409 && (error === 'event_conflict' || error === 'opportunity_version_conflict') ||
          httpStatus === 422 && (error === 'contact_mismatch' || error === 'not_reopenable'))
        return { kind: 'permanent', reason: error };
    }
  }
  return unrecognized(httpStatus, data, true);
}
