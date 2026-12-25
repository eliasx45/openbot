import { isNullableRoutineModel, isNullableThreadModel, isRoutineModelEntries } from "@openbot/contracts/ipc";
import { guardedDecoder } from "@openbot/contracts/ipc-decoding";

export const decodeRoutineModelEntries = guardedDecoder(isRoutineModelEntries, "routine models response");
export const decodeRoutineModelChoice = guardedDecoder(isNullableRoutineModel, "routine model response");
export const decodeThreadModelChoice = guardedDecoder(isNullableThreadModel, "thread model response");
