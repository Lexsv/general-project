import { createRef, useLayoutEffect, useState } from "react";
import { FormControlLabel, Switch } from "@mui/material";
import { arcadeSound, mascotSound } from "./sound";
import { actionDuration, startChatAction, type ActionName } from "./chat-actions";

const preference = "workspace.animatedActions";
type Snapshot = { copy: HTMLElement; bounds: DOMRect; following: Element[] };

function snapshot(row: HTMLElement): Snapshot {
  // Only copy the presentational session row, never the conversation pane.
  const copy = row.cloneNode(true) as HTMLElement;
  copy.inert = true;
  copy.querySelectorAll(".Mui-disabled").forEach((node) => node.classList.remove("Mui-disabled"));
  copy.querySelectorAll("[id], [tabindex], [title]").forEach((node) => {
    node.removeAttribute("id");
    node.removeAttribute("tabindex");
    node.removeAttribute("title");
  });
  const following = Array.from(row.parentElement!.children);
  return {
    copy,
    bounds: row.getBoundingClientRect(),
    following: following.slice(following.indexOf(row) + 1),
  };
}

export class AnimatedActionManager {
  readonly list = createRef<HTMLUListElement>();
  enabled = false;
  private pending?: { type: ActionName; id: string; before?: Snapshot };
  private active?: AbortController;

  constructor() {
    try {
      this.enabled = localStorage.getItem(preference) === "true";
    } catch {
      /* Optional in private browsing and SSR. */
    }
  }

  setEnabled(value: boolean) {
    this.enabled = value;
    if (!value) this.cancel();
    try {
      localStorage.setItem(preference, String(value));
    } catch {
      /* Keep this tab's choice. */
    }
  }

  cancel = () => {
    this.pending = undefined;
    this.active?.abort();
    this.active = undefined;
  };

  private row(id: string) {
    const item = document.getElementById("session-actions-" + id)?.closest("li");
    return item && this.list.current?.contains(item) ? item : undefined;
  }

  // Called only by successful operations. The latest action supersedes any unfinished scene.
  emit(type: ActionName, id: string) {
    this.cancel();
    try {
      if (
        !this.enabled ||
        !this.list.current?.getClientRects().length ||
        matchMedia("(prefers-reduced-motion: reduce)").matches
      )
        return;
      const row = this.row(id);
      if (type === "CHAT_DELETED" && !row) return;
      this.pending = { type, id, before: row && type === "CHAT_DELETED" ? snapshot(row) : undefined };
    } catch {
      this.cancel();
    }
  }

  // Wait for React to commit the row insertion/removal, including external-store renders.
  committed() {
    if (!this.pending) return;
    try {
      const { type, id, before } = this.pending;
      const list = this.list.current;
      const row = this.row(id);
      if (!list || !list.getClientRects().length) {
        this.cancel();
        return;
      }
      if (before ? !!row : !row) return;
      this.pending = undefined;
      const media = matchMedia("(prefers-reduced-motion: reduce)");
      const bounds = before?.bounds ?? row!.getBoundingClientRect();
      if (media.matches || !bounds.width || !bounds.height || bounds.bottom < 0 || bounds.top >= innerHeight)
        return;
      const width = document.documentElement.clientWidth,
        height = innerHeight;
      const canvas = document.createElement("canvas");
      const ratio = Math.min(2, devicePixelRatio || 1);
      canvas.width = Math.ceil(width * ratio);
      canvas.height = Math.ceil(height * ratio);
      Object.assign(canvas.style, { position: "absolute", inset: "0", width: "100%", height: "100%" });
      const c = canvas.getContext("2d");
      if (!c) return;
      c.scale(ratio, ratio);
      let sound: ReturnType<typeof arcadeSound>;
      const draw = startChatAction(c, type, bounds, width, height, (event) => sound?.play(event));
      if (!draw) return;
      const controller = (this.active = new AbortController());
      const { signal } = controller;
      const cleanup = (fn: () => void) => signal.addEventListener("abort", fn, { once: true });
      const cancel = () => controller.abort();
      media.addEventListener("change", cancel, { signal });
      for (const event of ["resize", "pointerdown", "keydown", "pagehide"])
        window.addEventListener(event, cancel, { signal, capture: true });
      window.addEventListener("scroll", cancel, { signal });
      document.addEventListener("visibilitychange", cancel, { signal });

      const layer = document.createElement("div");
      layer.dataset.mascotAction = type;
      layer.setAttribute("aria-hidden", "true");
      layer.inert = true;
      Object.assign(layer.style, {
        position: "fixed",
        pointerEvents: "none",
        zIndex: "1250",
        inset: "0",
        overflow: "hidden",
      });
      const animate = (el: Element, frames: Keyframe[]) => {
        const animation = el.animate(frames, { duration: 1000, fill: "both" });
        cleanup(() => animation.cancel());
        animation.pause();
        animation.currentTime = 0;
        return (progress: number) => {
          animation.currentTime = 1000 * progress;
        };
      };
      const movements: ((progress: number) => void)[] = [];
      if (before) {
        Object.assign(before.copy.style, {
          position: "absolute",
          left: bounds.left + "px",
          top: bounds.top + "px",
          width: bounds.width + "px",
          height: bounds.height + "px",
        });
        layer.append(before.copy);
        // Leave the original gap until impact, then slide the surviving rows into place.
        for (const sibling of before.following)
          if (list.contains(sibling))
            movements.push(
              animate(sibling, [{ translate: "0 " + bounds.height + "px" }, { translate: "0 0" }]),
            );
        movements.push(animate(list, [{ paddingBottom: bounds.height + "px" }, { paddingBottom: "0px" }]));
      } else {
        movements.push(animate(row!, [{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0% 0 0)" }]));
      }
      layer.append(canvas);
      document.body.append(layer);
      cleanup(() => layer.remove());
      if (!mascotSound.muted) {
        try {
          sound = arcadeSound(0.4);
          cleanup(() => sound?.close());
        } catch {
          /* Sound is optional. */
        }
      }
      const start = performance.now();
      let frame = 0;
      let lastProgress = 0;
      cleanup(() => cancelAnimationFrame(frame));
      const tick = (now: number) => {
        try {
          const t = Math.max(0, (now - start) / 1000);
          if (
            t >= actionDuration ||
            !list.isConnected ||
            !list.getClientRects().length ||
            document.querySelector("dialog.grand-finale[open]")
          )
            return cancel();
          const current = row?.getBoundingClientRect() ?? bounds;
          if (!current.width) return cancel();
          c.clearRect(0, 0, width, height);
          const progress = draw(t, current);
          if (progress !== lastProgress) {
            if (before && lastProgress === 0) before.copy.remove();
            for (const update of movements) update(progress);
            lastProgress = progress;
          }
          frame = requestAnimationFrame(tick);
        } catch {
          cancel();
        }
      };
      tick(start);
    } catch {
      this.cancel();
    }
  }
}

export function useAnimatedActions(visible: boolean, expanded: boolean) {
  const [manager] = useState(() => new AnimatedActionManager());
  useLayoutEffect(() => manager.cancel, [manager, visible, expanded]);
  useLayoutEffect(() => {
    if (visible) manager.committed();
    else manager.cancel();
  });
  return manager;
}

export function AnimatedActionsToggle({ manager }: { manager: AnimatedActionManager }) {
  const [enabled, setEnabled] = useState(manager.enabled);
  return (
    <FormControlLabel
      label="Animated Actions"
      labelPlacement="start"
      sx={{ mx: 1, my: 0.25, display: "flex", justifyContent: "space-between", gap: 0.5 }}
      slotProps={{ typography: { variant: "caption", fontWeight: 600, color: "text.secondary" } }}
      control={
        <Switch
          size="small"
          sx={{ overflow: "clip" }}
          checked={enabled}
          onChange={(_, value) => {
            manager.setEnabled(value);
            setEnabled(value);
          }}
        />
      }
    />
  );
}
