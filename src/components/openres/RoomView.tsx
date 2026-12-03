"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Minus, Plus, RotateCcw } from "lucide-react";
import {
  Box3,
  Color,
  DirectionalLight,
  HemisphereLight,
  Material,
  Mesh,
  Object3D,
  PerspectiveCamera,
  Scene,
  Sphere,
  Spherical,
  Texture,
  Vector3,
  WebGLRenderer,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import styles from "./RoomView.module.css";

const overview = new Vector3(620, 1150, 1450).normalize();

function disposeModel(model: Object3D) {
  const materials = new Set<Material>();
  const textures = new Set<Texture>();
  model.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    object.geometry.dispose();
    const meshMaterials = Array.isArray(object.material) ? object.material : [object.material];
    meshMaterials.forEach((material) => materials.add(material));
  });
  for (const material of materials) {
    for (const value of Object.values(material)) {
      if (value instanceof Texture) textures.add(value);
    }
    material.dispose();
  }
  for (const texture of textures) {
    texture.dispose();
    if (typeof ImageBitmap !== "undefined" && texture.image instanceof ImageBitmap) texture.image.close();
  }
}

type Action = "left" | "right" | "up" | "down" | "in" | "out" | "reset";
const buttons = [
  ["left", "Rotate left", ArrowLeft],
  ["right", "Rotate right", ArrowRight],
  ["up", "Tilt up", ArrowUp],
  ["down", "Tilt down", ArrowDown],
  ["in", "Zoom in", Plus],
  ["out", "Zoom out", Minus],
  ["reset", "Reset view", RotateCcw],
] as const;

export default function RoomView({ src, onFloor }: { src: string; onFloor: () => void }) {
  const viewport = useRef<HTMLDivElement>(null);
  const act = useRef<(action: Action) => void>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    const host = viewport.current;
    if (!host) return;
    const controller = new AbortController();
    const { signal } = controller;
    let model: Object3D | undefined;
    let renderer: WebGLRenderer | undefined;
    let controls: OrbitControls | undefined;
    let observer: ResizeObserver | undefined;

    function release() {
      act.current = null;
      observer?.disconnect();
      controls?.dispose();
      if (renderer) {
        renderer.domElement.removeEventListener("webglcontextlost", fail);
        renderer.dispose();
        renderer.forceContextLoss();
        renderer.domElement.remove();
        renderer = undefined;
      }
      if (model) {
        disposeModel(model);
        model = undefined;
      }
    }

    function fail() {
      if (signal.aborted) return;
      release();
      setStatus("error");
    }

    async function load(host: HTMLDivElement) {
      const response = await fetch(src, { signal });
      if (!response.ok) throw new Error("Room model unavailable");
      const buffer = await response.arrayBuffer();
      if (signal.aborted) return;
      const gltf = await new GLTFLoader().parseAsync(buffer, "");
      if (signal.aborted) {
        disposeModel(gltf.scene);
        return;
      }

      model = gltf.scene;
      const bounds = new Box3().setFromObject(model).getBoundingSphere(new Sphere());
      if (!Number.isFinite(bounds.radius) || bounds.radius <= 0) throw new Error("Empty room model");

      const scene = new Scene();
      scene.background = new Color("#1c1b19");
      scene.add(model, new HemisphereLight("#fff8e8", "#7c786f", 2));
      const keyLight = new DirectionalLight("#fff8e8", 2);
      keyLight.position.copy(bounds.center).addScaledVector(overview, bounds.radius * 2);
      scene.add(keyLight);

      const camera = new PerspectiveCamera(35, 1, bounds.radius / 100, bounds.radius * 50);
      const output = new WebGLRenderer({ antialias: true });
      renderer = output;
      output.setPixelRatio(Math.min(window.devicePixelRatio, 2));
      output.domElement.setAttribute("aria-hidden", "true");
      output.domElement.addEventListener("webglcontextlost", fail);
      host.appendChild(output.domElement);

      const orbit = new OrbitControls(camera, output.domElement);
      controls = orbit;
      orbit.enablePan = false;
      orbit.minDistance = bounds.radius * 0.55;
      orbit.maxDistance = bounds.radius * 13;
      orbit.maxPolarAngle = Math.PI / 2 - 0.03;

      const draw = () => output.render(scene, camera);
      const framingDistance = (aspect: number) => {
        const vertical = camera.fov * Math.PI / 360;
        const horizontal = Math.atan(Math.tan(vertical) * aspect);
        return bounds.radius * 1.03 / Math.sin(Math.min(vertical, horizontal));
      };
      const fit = () => {
        orbit.target.copy(bounds.center);
        camera.position.copy(bounds.center).addScaledVector(overview, framingDistance(camera.aspect));
        orbit.update();
      };
      const resize = (reset = false) => {
        const width = Math.max(1, host.clientWidth);
        const height = Math.max(1, host.clientHeight);
        const previousDistance = framingDistance(camera.aspect);
        camera.aspect = width / height;
        const distance = framingDistance(camera.aspect);
        orbit.maxDistance = Math.max(bounds.radius * 13, distance * 2);
        camera.updateProjectionMatrix();
        output.setSize(width, height, false);
        if (reset) {
          fit();
        } else if (distance !== previousDistance) {
          camera.position.sub(orbit.target).multiplyScalar(distance / previousDistance).add(orbit.target);
          orbit.update();
        }
        draw();
      };

      orbit.addEventListener("change", draw);
      resize(true);
      observer = new ResizeObserver(() => resize());
      observer.observe(host);

      act.current = (action) => {
        if (action === "reset") {
          fit();
          return;
        }
        const direction = new Spherical().setFromVector3(camera.position.clone().sub(orbit.target));
        const step = Math.PI / 12;
        if (action === "left") direction.theta -= step;
        if (action === "right") direction.theta += step;
        if (action === "up") direction.phi -= step;
        if (action === "down") direction.phi += step;
        if (action === "in") direction.radius /= 1.2;
        if (action === "out") direction.radius *= 1.2;
        direction.phi = Math.min(orbit.maxPolarAngle, direction.phi);
        direction.makeSafe();
        camera.position.setFromSpherical(direction).add(orbit.target);
        orbit.update();
      };
      setStatus("ready");
    }

    void load(host).catch(fail);
    return () => {
      controller.abort();
      release();
    };
  }, [src]);

  return (
    <section className={styles.room} aria-label="3D room">
      <div className={styles.heading}>
        <div>
          <h2>3D room</h2>
          <p>Room layout only. Open the floor plan to check table availability or seat a party.</p>
        </div>
        <button type="button" className={styles.floorButton} onClick={onFloor}>Open floor plan</button>
      </div>
      <div className={styles.workspace}>
        <div className={styles.viewport} ref={viewport} />
        {status === "loading" && <p className={styles.message} role="status">Loading the room model…</p>}
        {status === "error" && <p className={styles.message} role="alert">The room model could not be displayed.</p>}
      </div>
      {status === "ready" && (
        <div className={styles.toolbar}>
          <div className={styles.controls} role="group" aria-label="Room camera controls">
            {buttons.map(([action, label, Icon]) => (
              <button key={action} type="button" aria-label={label} title={label} onClick={() => act.current?.(action)}>
                <Icon size={17} aria-hidden />
              </button>
            ))}
          </div>
          <p>Drag to rotate. Scroll or pinch to zoom.</p>
        </div>
      )}
    </section>
  );
}
