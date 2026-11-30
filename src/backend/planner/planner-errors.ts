import { Schema } from "effect";

export class PlannerError extends Schema.TaggedError<PlannerError>()("PlannerError", {
  code: Schema.Literals(["invalid", "missing", "refused", "conflict"]),
  message: Schema.String,
}) {}

export const plannerFail = (code: PlannerError["code"], message: string) => new PlannerError({ code, message });
