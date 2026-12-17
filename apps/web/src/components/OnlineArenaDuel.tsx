import { useEffect, useRef } from "react";
import * as THREE from "three";
import { AD_HALFX, AD_HALFZ, type ADOver, type ADSnapshot, type ADStart } from "@party-monopoly/types";
import { resolveLook } from "../game/avatars.js";
import { isGameKey, moveVector } from "../game/keybinds.js";
import { useT } from "../i18n/index.js";
import { createStage } from "../three/stage.js";
import { frameArena } from "../three/cameraRig.js";
import { createPuppet, type Puppet } from "../three/character.js";
import { TouchStick } from "./TouchStick.js";

// The Rent Showdown, online: both players scramble for coins and most coins wins
// the rent multiplier. A dumb renderer of the server's authoritative sim — it
// sends a movement vector and draws the snapshots, exactly like the party round.
// Spectators get the same view with no controls.
export function OnlineArenaDuel({
  start,
  snap,
  over,
  onInput,
}: {
  start: ADStart;
  /** stable ref written at 20Hz, read per frame — not reactive */
  snap: { current: ADSnapshot | null };
  over: ADOver | null;
  onInput: (dx: number, dy: number) => void;
}): JSX.Element {
  const t = useT();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hudRef = useRef<HTMLDivElement | null>(null);
  const youPlay = start.you >= 0;

  useEffect(() => {
    const canvas = canvasRef.current!;
    const stage = createStage(canvas, {
      width: canvas.width,
      height: canvas.height,
      background: "#0c1119",
      fov: 48,
      fog: null,
      sun: { color: "#fff0d4", intensity: 1.4, pos: [-5, 16, 7], extent: 12 },
      hemi: { sky: "#bcd4ff", ground: "#2a3550", intensity: 0.8 },
      toneMapping: THREE.ACESFilmicToneMapping,
      toneMappingExposure: 1.12,
    });
    const { scene, camera, renderer } = stage;
    renderer.shadowMap.enabled = false;
    stage.sun.castShadow = false;
    frameArena(camera, { center: new THREE.Vector3(0, 0, 0), radius: 8.4, tiltDeg: 52, yawDeg: 6, margin: 1.05 });

    const ramp = new THREE.DataTexture(new Uint8Array([120, 200, 255]), 3, 1, THREE.RedFormat);
    ramp.minFilter = THREE.NearestFilter;
    ramp.magFilter = THREE.NearestFilter;
    ramp.needsUpdate = true;

    const floor = new THREE.Mesh(new THREE.PlaneGeometry(AD_HALFX * 2, AD_HALFZ * 2), new THREE.MeshToonMaterial({ color: "#2f8a44", gradientMap: ramp }));
    floor.rotation.x = -Math.PI / 2;
    scene.add(floor);
    const rimMat = new THREE.MeshToonMaterial({ color: "#245a30", gradientMap: ramp });
    for (const [w, d, x, z] of [
      [AD_HALFX * 2 + 0.6, 0.5, 0, -AD_HALFZ - 0.2],
      [AD_HALFX * 2 + 0.6, 0.5, 0, AD_HALFZ + 0.2],
      [0.5, AD_HALFZ * 2 + 0.6, -AD_HALFX - 0.2, 0],
      [0.5, AD_HALFZ * 2 + 0.6, AD_HALFX + 0.2, 0],
    ] as const) {
      const b = new THREE.Mesh(new THREE.BoxGeometry(w, 0.6, d), rimMat);
      b.position.set(x, 0.15, z);
      scene.add(b);
    }

    // each side wears the look its player chose, so you can tell who is who
    const puppets: Puppet[] = start.sides.map((side, i) =>
      createPuppet(scene, resolveLook(side.look), { toon: true, outline: i === start.you ? "#ffd23f" : "#ff5566" }),
    );
    for (const p of puppets) p.group.scale.setScalar(0.9);

    // a pool of coins reused across the duel — the snapshot says which are live
    const coinGeo = new THREE.CylinderGeometry(0.34, 0.34, 0.1, 14);
    const coinMat = new THREE.MeshStandardMaterial({ color: "#ffd23f", emissive: "#ffae00", emissiveIntensity: 0.6, metalness: 0.3, roughness: 0.4 });
    const coins = Array.from({ length: 10 }, () => {
      const m = new THREE.Mesh(coinGeo, coinMat);
      m.rotation.x = Math.PI / 2;
      m.visible = false;
      scene.add(m);
      return m;
    });

    // local smoothing: snapshots arrive at 20Hz but we draw at 60
    const shown = start.sides.map((_, i) => new THREE.Vector3(i === 0 ? -AD_HALFX * 0.6 : AD_HALFX * 0.6, 0, 0));
    const keys = new Set<string>();
    const sent = { dx: 0, dy: 0 };

    function sendInput(): void {
      if (!youPlay) return;
      const { dx, dy } = moveVector(keys);
      if (dx !== sent.dx || dy !== sent.dy) {
        sent.dx = dx;
        sent.dy = dy;
        onInput(dx, dy);
      }
    }
    const down = (e: KeyboardEvent): void => {
      const k = e.key.toLowerCase();
      keys.add(k);
      if (isGameKey(k)) e.preventDefault();
      sendInput();
    };
    const up = (e: KeyboardEvent): void => {
      keys.delete(e.key.toLowerCase());
      sendInput();
    };
    // a blur mid-keypress would otherwise leave you running forever
    const blur = (): void => {
      keys.clear();
      sendInput();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);

    let raf = 0;
    let last = performance.now();
    function frame(now: number): void {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const s = snap.current;
      if (s) {
        s.pos.forEach((p, i) => {
          const target = new THREE.Vector3(p[0], 0, p[1]);
          const pup = puppets[i];
          if (!pup) return;
          const prev = shown[i]!;
          const speed = prev.distanceTo(target) / Math.max(dt, 1e-4);
          prev.lerp(target, Math.min(1, dt * 14)); // smooth the 20Hz steps
          pup.group.position.copy(prev);
          if (speed > 0.2) pup.faceYaw(Math.atan2(target.x - prev.x, target.z - prev.z), dt);
          pup.animate(Math.min(speed, 8), dt);
        });
        coins.forEach((m, i) => {
          const c = s.coins[i];
          m.visible = !!c;
          if (c) {
            m.position.set(c.x, 0.4, c.z);
            m.rotation.z += dt * 3;
          }
        });
        if (hudRef.current) {
          const left = s.time;
          hudRef.current.textContent =
            left < 0 ? String(Math.ceil(-left)) : `${s.score[0]} — ${s.score[1]}   ·   ${Math.ceil(left)}s`;
        }
      }
      renderer.render(scene, camera);
      raf = requestAnimationFrame(frame);
    }
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
      for (const p of puppets) p.dispose();
      ramp.dispose();
      stage.dispose();
    };
  }, [start, snap, onInput, youPlay]);

  const youWon = over && start.you >= 0 && over.winner === start.you;

  return (
    <section style={{ margin: "16px 0" }}>
      <div style={{ marginBottom: 8, fontWeight: 800 }}>
        {t("Rent Showdown")} — {start.sides[0].name} {t("vs")} {start.sides[1].name}
        <span style={{ marginLeft: 10, fontWeight: 400, color: "var(--muted)", fontSize: 13 }}>
          {t("grab the most coins")} · {start.propertyName} · R${start.baseRent}
        </span>
      </div>
      <div style={{ position: "relative", width: "100%", maxWidth: 820, margin: "0 auto" }}>
        <canvas
          ref={canvasRef}
          width={820}
          height={460}
          style={{ width: "100%", aspectRatio: "820 / 460", background: "#0c1119", borderRadius: 8, display: "block" }}
        />
        <div
          ref={hudRef}
          style={{
            position: "absolute",
            top: 12,
            left: 0,
            right: 0,
            textAlign: "center",
            color: "#fff",
            fontWeight: 900,
            fontSize: 24,
            textShadow: "0 2px 6px #000",
            pointerEvents: "none",
          }}
        />
        {!youPlay && (
          <div style={{ position: "absolute", bottom: 10, left: 0, right: 0, textAlign: "center", color: "rgba(255,255,255,0.7)", fontSize: 12, pointerEvents: "none" }}>
            {t("You're watching this one.")}
          </div>
        )}
        {youPlay && !over && <TouchStick onChange={onInput} />}

        {over && (
          <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", background: "rgba(8,10,14,0.8)", borderRadius: 8 }}>
            <div style={{ textAlign: "center", color: "#fff" }}>
              <div style={{ fontSize: 30, fontWeight: 900, color: youWon ? "#4ac36b" : start.you >= 0 ? "#d64545" : "#fff" }}>
                {over.score[0]} — {over.score[1]}
              </div>
              <div style={{ fontSize: 15, opacity: 0.85 }}>
                {start.you < 0
                  ? t("{who} wins the duel", { who: start.sides[over.winner].name })
                  : youWon
                    ? t("You win the duel!")
                    : t("You lost the duel.")}
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
