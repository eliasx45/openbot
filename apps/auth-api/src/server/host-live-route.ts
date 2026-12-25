import { Effect } from "effect";
import { sha256 } from "./crypto";
import { runApiResponse } from "./effect-runtime";
import {
  HOST_LIVE_CREDENTIAL_HEADER,
  HOST_LIVE_HOST_HEADER,
  type HostLiveBindings,
  hostLiveNamespace,
} from "./host-live";
import type { HostState } from "./host-state-object";
import { CheckingLiveCredential, type LiveCheckSteps, LiveCheckTrace } from "./live-credential";
import { countLiveFailure, liveFailureKind } from "./live-failure-counts";
import { RemoteControlPlaneError } from "./remote-control-plane";
import {
  apiError,
  bearerCredential,
  liveConnectionUnavailable,
  remoteControlPlaneErrorResponse,
  requestRemoteControlPlane,
  schedule,
} from "./request-auth";
import type { TruthCounterBindings } from "./truth-counters";

type HostLiveRouteBindings = HostLiveBindings & TruthCounterBindings;

function objectRequest(request: Request, hostId: string, credential: string | null): Request {
  const headers = new Headers(request.headers);
  headers.delete("Authorization");
  headers.delete(HOST_LIVE_CREDENTIAL_HEADER);
  headers.set(HOST_LIVE_HOST_HEADER, hostId);
  if (credential) headers.set(HOST_LIVE_CREDENTIAL_HEADER, credential);
  return new Request(request, { headers });
}

function serverFailure(error: unknown): boolean {
  return !(error instanceof RemoteControlPlaneError) || error.status >= 500;
}

const openHostSocket = Effect.fn("HostLive.open")(function* (
  request: Request,
  namespace: DurableObjectNamespace<HostState>,
  hostId: string,
  bindings: TruthCounterBindings,
) {
  const machineToken = bearerCredential(request);
  if (!machineToken) return apiError(401, "host_unauthorized", "The host credential is invalid.");
  const startedAt = Date.now();
  const trace: LiveCheckSteps = { steps: [] };
  const counted = (step?: string) => {
    const now = Date.now();
    const steps = step ? [...trace.steps, step] : trace.steps;
    schedule(countLiveFailure(bindings, liveFailureKind(request.cf?.colo, steps, now - startedAt), now));
  };
  yield* requestRemoteControlPlane()
    .assertHostCredential(hostId, machineToken)
    .pipe(
      Effect.provideService(CheckingLiveCredential, true),
      Effect.provideService(LiveCheckTrace, trace),
      Effect.tapError((error) => Effect.sync(() => serverFailure(error) && counted())),
    );
  const credential = yield* sha256(machineToken).pipe(Effect.orElseSucceed(() => null));
  if (request.signal.aborted) {
    counted("aborted");
    return liveConnectionUnavailable();
  }
  return yield* Effect.tryPromise(() =>
    namespace.get(namespace.idFromName(hostId)).fetch(objectRequest(request, hostId, credential)),
  ).pipe(
    Effect.orElseSucceed(() => {
      counted("upgrade_failed");
      return liveConnectionUnavailable();
    }),
  );
});

export function hostLiveResponse(request: Request, hostId: string, bindings: HostLiveRouteBindings): Promise<Response> {
  const namespace = hostLiveNamespace(bindings);
  if (!namespace) return Promise.resolve(apiError(404, "not_found", "The requested resource was not found."));
  if (request.method !== "GET")
    return Promise.resolve(apiError(405, "method_not_allowed", "This method is not supported."));
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
    return Promise.resolve(apiError(426, "upgrade_required", "Open this address as a WebSocket."));
  return runApiResponse(openHostSocket(request, namespace, hostId, bindings), remoteControlPlaneErrorResponse);
}
