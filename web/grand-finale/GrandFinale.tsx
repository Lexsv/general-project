import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Replay from "@mui/icons-material/Replay";
import VolumeOff from "@mui/icons-material/VolumeOff";
import VolumeUp from "@mui/icons-material/VolumeUp";
import ArrowBack from "@mui/icons-material/ArrowBack";
import { lettering } from "./art";
import { pixels } from "./sprites";
import { DestructionMode } from "./DestructionMode";
import { startScene } from "./scene";
import { arcadeSound, mascotSound } from "./sound";
import "./finale.css";

const bubble = lettering("LET'S GO!");
const fox: Record<string, string> = {};
pixels("fox", (color, x, y, width) => {
  fox[color] = (fox[color] ?? "") + `M${x} ${y}h${width}v1h-${width}Z`;
});

function prefersStill() {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function GrandFinale() {
  const button = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const audio = useRef<ReturnType<typeof arcadeSound>>(undefined);
  const [interactive, setInteractive] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const play = useCallback((event: string) => audio.current?.play(event), []);
  const [run, setRun] = useState(0);
  const [quiet, setQuiet] = useState(mascotSound.muted);
  const [still, setStill] = useState(prefersStill);
  const open = run > 0;

  function sound(enabled: boolean) {
    audio.current?.close();
    audio.current = undefined;
    if (enabled) {
      try {
        audio.current = arcadeSound();
      } catch {
        /* Audio can be blocked by the browser. */
      }
    }
  }

  function launch(game: boolean) {
    setInteractive(game);
    sound(!quiet && !still);
    setRun((n) => n + 1);
  }

  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const change = () => {
      if (preference.matches) sound(false);
      setStill(preference.matches);
    };
    preference.addEventListener("change", change);
    return () => {
      preference.removeEventListener("change", change);
      sound(false);
    };
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    const modal = dialog.current!;
    modal.showModal();
    return () => {
      sound(false);
      modal.close();
      button.current?.focus({ preventScroll: true });
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!run || interactive) return;
    return startScene(canvas.current!, button.current!, still, play);
  }, [run, still, interactive, play]);

  return (
    <>
      <div
        className="finale-entry"
        onPointerEnter={() => setDismissed(false)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setDismissed(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !dismissed) {
            e.stopPropagation();
            button.current?.focus();
            setDismissed(true);
          }
        }}
      >
        <button
          type="button"
          ref={button}
          className="finale-launch"
          aria-label="Let's go! Play the Day 35 grand finale"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => launch(false)}
        >
          <svg aria-hidden="true" viewBox="0 0 58 21" shapeRendering="crispEdges">
            <path fill="#191534" d="M2 0H56V2H58V15H56V17H34V19H32V21H28V17H2V15H0V2H2Z" />
            <path fill="#fffadc" d="M2 2H56V15H32V17H30V15H2Z" />
            <path fill="#191534" transform={`translate(${(58 - bubble.width) / 2} 5)`} d={bubble.d} />
          </svg>
          <svg aria-hidden="true" viewBox="0 0 24 24" shapeRendering="crispEdges">
            {Object.entries(fox).map(([fill, d]) => (
              <path key={fill} fill={fill} d={d} />
            ))}
          </svg>
        </button>
        {!dismissed && !open && (
          <div className="finale-choices" role="group" aria-label="Grand finale modes">
            <button type="button" onClick={() => launch(false)}>
              GO!
            </button>
            <button type="button" onClick={() => launch(true)}>
              PLAY
            </button>
          </div>
        )}
      </div>
      {open &&
        createPortal(
          <dialog
            className="grand-finale"
            ref={dialog}
            aria-label="Day 35 grand finale"
            onCancel={(event) => {
              event.preventDefault();
              setRun(0);
            }}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Escape") {
                event.preventDefault();
                setRun(0);
              }
            }}
          >
            {interactive ? (
              <DestructionMode key={run} launcher={button.current!} play={play} reduced={still} />
            ) : (
              <canvas
                ref={canvas}
                role="img"
                aria-label="WE DID IT! 35 days. One journey. Challenge complete. Our fox and dinosaur crew celebrate together."
              />
            )}
            <div className="finale-controls">
              <button type="button" onClick={() => setRun(0)}>
                <ArrowBack /> Back to App
              </button>
              <button
                type="button"
                aria-pressed={quiet || still}
                disabled={still}
                onClick={() => {
                  sound(quiet);
                  mascotSound.muted = !quiet;
                  setQuiet(!quiet);
                }}
              >
                {quiet || still ? <VolumeOff /> : <VolumeUp />}
                {quiet || still ? "Unmute" : "Mute"}
              </button>
              <button type="button" onClick={() => launch(interactive)}>
                <Replay /> Replay
              </button>
            </div>
          </dialog>,
          document.body,
        )}
    </>
  );
}
