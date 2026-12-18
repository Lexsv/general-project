import { useEffect, useRef, useState } from "react";
import { startGame } from "./game";
import { startScene } from "./scene";

type Props = { launcher: HTMLElement; play: (event: string) => void; reduced: boolean };

export function DestructionMode({ launcher, play, reduced }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [score, setScore] = useState({ hits: 0, total: 0 });
  const [winner, setWinner] = useState<{ x: number; y: number }>();
  const percent = score.total ? Math.floor((100 * score.hits) / score.total) : 0;

  useEffect(() => startGame(canvas.current!, launcher, play, setScore, setWinner), [launcher, play]);
  useEffect(() => {
    if (winner) return startScene(canvas.current!, launcher, reduced, play, winner);
  }, [launcher, play, reduced, winner]);

  return (
    <>
      <canvas
        ref={canvas}
        role="img"
        tabIndex={-1}
        aria-label={
          winner
            ? "WE DID IT! 35 days. One journey. Challenge complete."
            : "Fox destruction mode. Move with the arrow keys or WASD. Space swings the hammer. Escape exits."
        }
      />
      {!winner && (
        <div className="smash-hud">
          <div className="smash-score" role="status" aria-live="polite" aria-atomic="true">
            <div>
              <b>SMASHED</b>{" "}
              <strong>
                {score.hits} / {score.total}
              </strong>{" "}
              <em>{percent}%</em>
            </div>
            <div className="smash-meter">
              <div style={{ width: percent + "%" }} />
            </div>
          </div>
          <div className="smash-keys">
            <span>
              <kbd>WASD</kbd> or <kbd>↑←↓→</kbd> Move
            </span>
            <span>
              <kbd>SPACE</kbd> Hammer
            </span>
            <span>
              <kbd>ESC</kbd> Exit
            </span>
          </div>
        </div>
      )}
    </>
  );
}
