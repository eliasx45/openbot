import { Effect, Schema } from "effect";
import type { SendCommand } from "./browser-cdp-values";
import { numberValue, recordValue, stringValue } from "./browser-cdp-values";
import { type BrowserOperationError, browserFailure } from "./browser-effects";

export const BROWSER_FILL_FIELDS_MAX_FIELDS = 16;
export const BROWSER_FILL_FIELDS_MAX_TEXT_BYTES = 16_384;
export const BROWSER_FILL_FIELDS_MAX_TIMEOUT_MS = 30 * 1_000;

export interface BrowserFieldInput {
  ref: string;
  text: string;
}

const rejection = Schema.Literals([
  "deadline",
  "policy_changed",
  "stale_snapshot",
  "document_changed",
  "invalid_target",
  "target_changed",
]);

export class BrowserFillFieldsFailure extends Schema.TaggedError<BrowserFillFieldsFailure>()(
  "BrowserFillFieldsFailure",
  { reason: rejection },
) {}

export type BrowserFillFieldsReason = typeof rejection.Type | "tab_closed" | "input_failed" | "snapshot_failed";

export function fillFieldsFailure(reason: typeof rejection.Type) {
  const refusal = new BrowserFillFieldsFailure({ reason });
  return browserFailure(refusal);
}

export interface BrowserFillFieldsProgress {
  stopped: boolean;
  failedIndex: number | null;
  uncertainIndex: number | null;
  confirmed: number[];
}

export interface BrowserPreparedField {
  verify: () => Effect.Effect<void, BrowserOperationError>;
  replace: () => Effect.Effect<void, BrowserOperationError>;
}

export function requireFillTime(progress: BrowserFillFieldsProgress, deadline: number) {
  return Effect.suspend(() =>
    !progress.stopped && Date.now() < deadline ? Effect.void : Effect.fail(fillFieldsFailure("deadline")),
  );
}

export const fillPreparedFields = Effect.fn("BrowserFillFields.fillPrepared")(function* (
  fields: readonly BrowserPreparedField[],
  progress: BrowserFillFieldsProgress,
  deadline: number,
  policy: Effect.Effect<void, BrowserOperationError>,
) {
  const write = (field: BrowserPreparedField, index: number) =>
    Effect.gen(function* () {
      progress.failedIndex = index;
      yield* requireFillTime(progress, deadline);
      yield* policy;
      yield* field.verify();
      yield* field.replace();
      progress.uncertainIndex = null;
      progress.confirmed.push(index);
    });
  yield* Effect.forEach(fields, write, { discard: true, concurrency: 1 });
  progress.failedIndex = null;
});

export const fillDocumentId = Effect.fn("BrowserFillFields.document")(function* (send: SendCommand) {
  const root = (yield* send("DOM.getDocument", { depth: 0 })).root;
  const id = numberValue(recordValue(root)?.backendNodeId);
  if (!id) return yield* fillFieldsFailure("document_changed");
  return id;
});

const FILL_FIELD_STATE_FUNCTION = String.raw`function(previous, site, selectAll, written, needsFocus) {
  const field = this;
  if (top !== window || site !== location.origin) return null;
  if (field.ownerDocument !== document || !field.isConnected) return null;
  const tag = field.localName;
  const input = tag === 'input' && /^(text|search|tel|url|email)$/.test(field.type);
  if (!(input || tag === 'textarea')) return null;
  if (field.matches(':disabled,[aria-disabled="true"]') || field.disabled || field.readOnly || field.isContentEditable) return null;
  const attr = name => field.getAttribute(name);
  const ownHint = attr('autocomplete');
  const formHint = field.form?.getAttribute('autocomplete');
  const hints = (ownHint || formHint || '').toLowerCase().split(/\s+/);
  if (hints.some(hint => /password|^one-time-code$|^cc-/.test(hint))) return null;
  if (!field.getClientRects().length) return null;
  let element = field;
  while (element) {
    const style = getComputedStyle(element);
    if (Element.prototype.hasAttribute.call(element, 'hidden') || Element.prototype.hasAttribute.call(element, 'inert') || element.getAttribute('aria-hidden') === 'true' || style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || style.contentVisibility === 'hidden' || style.opacity === '0') return null;
    element = element.parentElement ?? element.getRootNode()?.host;
  }
  const attributes = ['id','name','aria-label','placeholder','maxlength','pattern'].map(attr);
  const identity = JSON.stringify([tag, field.type || '', ownHint, formHint, ...attributes]);
  const value = field.value;
  if (previous !== null) {
    const [priorIdentity, priorValue] = JSON.parse(previous);
    if (priorIdentity !== identity || (written === null && priorValue !== value)) return null;
  }
  if (written !== null && value !== written) return null;
  if (needsFocus || selectAll) {
    let root = document;
    while (root.activeElement?.shadowRoot?.activeElement) root = root.activeElement.shadowRoot;
    if (root.activeElement !== field) return null;
    if (selectAll) field.select();
  }
  return JSON.stringify([identity, value]);
}`;

export const inspectFillField = Effect.fn("BrowserFillFields.inspect")(function* (
  send: SendCommand,
  objectId: string,
  origin: string,
  expected: string | null,
  options: { select?: boolean; active?: boolean; written?: string } = {},
) {
  const args = [expected, origin, options.select === true, options.written ?? null, options.active === true];
  const response = yield* send("Runtime.callFunctionOn", {
    functionDeclaration: FILL_FIELD_STATE_FUNCTION,
    objectId,
    returnByValue: true,
    arguments: args.map((value) => ({ value })),
  });
  const fingerprint = stringValue(recordValue(response.result)?.value);
  if (!fingerprint || response.exceptionDetails) return yield* fillFieldsFailure("target_changed");
  return fingerprint;
});
