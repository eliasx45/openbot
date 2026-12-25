import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { browserFailure } from "./browser-effects";

export const ENTER_PICKER_VALUE_FUNCTION = `function(text) {
  const formats = {
    date: 'YYYY-MM-DD', time: 'HH:MM (24-hour)', 'datetime-local': 'YYYY-MM-DDTHH:MM', month: 'YYYY-MM', week: 'YYYY-Www',
    color: '#RRGGBB', range: '',
  };
  const type = this.type;
  if (this.localName !== 'input' || !Object.hasOwn(formats, type)) return null;
  if (this.readOnly && type !== 'color' && type !== 'range') return { status: 'read-only' };
  const { set } = Object.getOwnPropertyDescriptor(this.ownerDocument.defaultView.HTMLInputElement.prototype, 'value');
  const wanted = text.trim();
  const spare = this.ownerDocument.createElement('input');
  spare.type = type;
  for (const name of ['min', 'max', 'step', 'value']) if (this.hasAttribute(name)) spare.setAttribute(name, this.getAttribute(name));
  set.call(spare, wanted);
  const accepted = spare.value;
  const limit = (name, usual) => {
    const value = Number.parseFloat(this.getAttribute(name) ?? '');
    return Number.isFinite(value) ? value : usual;
  };
  if (type === 'range') {
    if (wanted === '' || Number(wanted) !== Number(accepted))
      return { status: 'refused', format: 'number from ' + limit('min', 0) + ' to ' + limit('max', 100) + (this.step === 'any' ? '' : ', step ' + limit('step', 1)) };
  } else {
    const refused = type === 'color'
      ? accepted === '#000000' && !/^(?:#000|#000000|black)$/i.test(wanted)
      : accepted === '' && wanted !== '';
    if (refused) return { status: 'refused', format: formats[type] };
  }
  const before = this.value;
  set.call(this, wanted);
  if (this.value !== before) {
    this.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    this.dispatchEvent(new Event('change', { bubbles: true }));
  }
  return { status: this.isConnected && this.value !== accepted ? 'changed' : 'entered' };
}`;

const DATE_BEFORE_KEYS = /^ *\d{4,6}-(?:W\d{2}|\d{2}(?:-\d{2}(?:[T ]\d{2}:\d{2}[\d:.]*)?)?) *(?=[\t\n]|$)/;

export const dateBeforeKeys = (text: string) => DATE_BEFORE_KEYS.exec(text)?.[0];

export const partsBetweenKeys = (text: string) => text.match(/[^\t\n]*[\t\n]|[^\t\n]+/g) ?? [];

export const MAX_PICKER_TABS = 12;

export const pickerValueEntered = Effect.fn("Browser.pickerValueEntered")(function* (outcome: unknown) {
  if (!isDynamicRecord(outcome)) return false;
  switch (outcome.status) {
    case "read-only":
      return yield* browserFailure(new Error(sourceText("error.backend.browserTypingReadOnly")));
    case "refused": {
      const format = isString(outcome.format) ? outcome.format : "";
      return yield* browserFailure(new Error(sourceText("error.backend.browserTypingValueRefused", { format })));
    }
    case "changed":
      return yield* browserFailure(new Error(sourceText("error.backend.browserTypingValueChanged")));
    default:
      return true;
  }
});
