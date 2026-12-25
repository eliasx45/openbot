import { Button, type ButtonProps } from "@openbot/ui";
import { createEffect, createSignal, onSettled } from "solid-js";

export interface UiHoldButtonProps extends Pick<ButtonProps, "variant" | "children"> {
  ref?: ((button: HTMLButtonElement) => void) | undefined;
  describedBy?: string | undefined;
  disabled?: boolean | undefined;
  holdMs: number;
  onClickWithoutHold(): void;
  onComplete(): void;
}

function activationKey(event: KeyboardEvent) {
  return event.key === " " || event.key === "Enter";
}

export function UiHoldButton(props: UiHoldButtonProps) {
  const [pressed, setPressed] = createSignal(false);
  let press: number | "complete" | undefined;

  function release() {
    if (typeof press !== "number") return;
    window.clearTimeout(press);
    press = undefined;
    setPressed(false);
  }

  function begin() {
    if (typeof press === "number" || props.disabled) return;
    setPressed(true);
    press = window.setTimeout(() => {
      press = "complete";
      setPressed(false);
      if (!props.disabled) props.onComplete();
    }, props.holdMs);
  }

  function click() {
    const shortPress = press !== "complete";
    release();
    press = undefined;
    if (shortPress && !props.disabled) props.onClickWithoutHold();
  }

  function keyDown(event: KeyboardEvent) {
    if (!activationKey(event)) return;
    event.preventDefault();
    if (!event.repeat) begin();
  }

  createEffect(
    () => props.disabled,
    (disabled) => {
      if (disabled) release();
    },
  );
  onSettled(() => release);

  return (
    <Button
      class="ui-block-hold"
      size="sm"
      type="button"
      disabled={props.disabled}
      ref={(button: HTMLButtonElement) => props.ref?.(button)}
      variant={props.variant ?? "default"}
      aria-describedby={props.describedBy}
      data-holding={pressed() ? "" : undefined}
      style={{ "--ui-block-hold-duration": `${props.holdMs}ms` }}
      onKeyDown={keyDown}
      onKeyUp={(event: KeyboardEvent) => {
        if (activationKey(event)) release();
      }}
      onPointerDown={(event: PointerEvent) => {
        if (event.button <= 0) begin();
      }}
      onPointerCancel={release}
      onPointerLeave={release}
      onPointerUp={release}
      onBlur={release}
      onClick={click}
    >
      <span aria-hidden="true" class="ui-block-hold-fill" />
      <span class="ui-block-hold-label">{props.children}</span>
    </Button>
  );
}
