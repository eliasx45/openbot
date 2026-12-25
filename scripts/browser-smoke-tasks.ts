export const SECRET_PARTS = ["stuck-submit", "captcha", "forms", "recording", "passcode", "sign-in-pages"] as const;
export type SecretPart = (typeof SECRET_PARTS)[number];

export const TASK_SCENARIOS = [
  "hidden-code-field",
  "stuck-click-live-view",
  "controls",
  "popups",
  "select-postback",
  "upload-quota",
  "typing-at-focus",
  "late-draw",
  "page-part-proxy",
  "site-data",
  "takeover-stuck-page",
  "typing-focus",
  "cookie-banner",
  "no-scripts",
  "live-view",
  "evaluation",
  "identity",
  "redirect-navigation",
  "picker-fields",
  "focus",
  "background",
  "agent-tab-background",
  "stalled-open",
  "file-input-pages",
  "styled-radio",
  "screenshot-format",
  "tool-boundary",
] as const;
export type TaskScenario = (typeof TASK_SCENARIOS)[number];

export const SKIP_TASK_SCENARIOS_FLAG = "--skip-task-scenarios";
