import { Dispatcher, getGlobalDispatcher } from "undici";

class WithoutHeaderLimit extends Dispatcher {
  override dispatch(options: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler): boolean {
    return getGlobalDispatcher().dispatch({ ...options, headersTimeout: 0 }, handler);
  }
}

export const withoutHeaderLimit = new WithoutHeaderLimit();
