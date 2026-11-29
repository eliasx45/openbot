import { createSignal } from "solid-js";

const PLANNER_PREVIEW_STORAGE_KEY = "openbot:fork-planner-preview";

function readPlannerPreview(): boolean {
  try {
    return window.localStorage.getItem(PLANNER_PREVIEW_STORAGE_KEY) === "on";
  } catch {
    return false;
  }
}

const [plannerPreview, setPlannerPreviewShown] = createSignal(
  typeof window === "undefined" ? false : readPlannerPreview(),
);

function readStorageIntoSignal(event: StorageEvent): void {
  if (event.key !== null && event.key !== PLANNER_PREVIEW_STORAGE_KEY) return;
  setPlannerPreviewShown(readPlannerPreview());
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", readStorageIntoSignal);
  import.meta.hot?.dispose(() => {
    window.removeEventListener("storage", readStorageIntoSignal);
  });
}

export function usePlannerPreview(): () => boolean {
  return plannerPreview;
}

export function setPlannerPreview(on: boolean): void {
  try {
    if (on) window.localStorage.setItem(PLANNER_PREVIEW_STORAGE_KEY, "on");
    else window.localStorage.removeItem(PLANNER_PREVIEW_STORAGE_KEY);
  } catch {}
  setPlannerPreviewShown(on);
}
