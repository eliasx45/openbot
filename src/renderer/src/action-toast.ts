import { type ExternalToast, toast } from "@openbot/ui";
import { FADE_TOAST_CLASS } from "@openbot/ui/planner-motion/FadeToast";
import { playActionSound } from "./action-sounds";

type ToastMessage = Parameters<typeof toast>[0];
type Outcome = "success" | "warning" | "error";

/** Fork (WP-MOTION, REPORT §3b #11): an action's outcome fades in place from 45 % in 133 ms, with no slide. */
export function withFadeIn(data?: ExternalToast): ExternalToast {
  return { ...data, class: data?.class ? `${FADE_TOAST_CLASS} ${data.class}` : FADE_TOAST_CLASS };
}

function showOutcome(outcome: Outcome) {
  return (message: ToastMessage, data?: ExternalToast): string | number => {
    playActionSound(outcome, { emphasis: "subtle" });
    return toast[outcome](message, withFadeIn(data));
  };
}

export const actionToast = {
  success: showOutcome("success"),
  warning: showOutcome("warning"),
  error: showOutcome("error"),
};
