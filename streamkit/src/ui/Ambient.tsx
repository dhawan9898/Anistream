// Ambient.tsx - The light a picture throws on the screen behind it. The picture is drawn onto a tiny
// canvas and stretched, so the blur is free: no CSS filter runs while the page scrolls.
import React, { useEffect, useRef, useState } from 'react';

const SIZE = 32;
const EDGE = 4;
// Longer than the fade in stage.css.
const SWAP_MS = 1400;

const Light: React.FC<{ image: string }> = ({ image }) => {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      const ctx = ref.current?.getContext('2d');
      if (cancelled || !ctx) return;
      ctx.filter = 'blur(2.5px) saturate(1.5)';
      ctx.drawImage(img, -EDGE, -EDGE, SIZE + EDGE * 2, SIZE + EDGE * 2);
      setReady(true);
    };
    img.src = image;
    return () => { cancelled = true; img.onload = null; };
  }, [image]);
  return <canvas ref={ref} width={SIZE} height={SIZE} className={ready ? 'ambient-light on' : 'ambient-light'} />;
};

export const Ambient: React.FC<{ image?: string }> = ({ image }) => {
  // The previous light stays underneath until the new one has faded in over it.
  const [lights, setLights] = useState<string[]>(image ? [image] : []);
  if (image && lights[lights.length - 1] !== image) setLights([...lights.filter(l => l !== image).slice(-1), image]);
  useEffect(() => {
    if (lights.length < 2) return;
    const timer = window.setTimeout(() => setLights(l => l.slice(-1)), SWAP_MS);
    return () => window.clearTimeout(timer);
  }, [lights]);
  return (
    <div className="ambient" aria-hidden="true">
      {lights.map(l => <Light key={l} image={l} />)}
    </div>
  );
};
