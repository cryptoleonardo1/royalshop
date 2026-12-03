"use client";

// The hero card hangs from a pin on an elastic cord: with a mouse it can be pulled away and it springs back.
// Touch is left alone, so a swipe over the card still scrolls the page.
// The card must contain an element marked data-tag-hole: the cord ends there.

import { useEffect, useRef, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import css from "./shop.module.css";

// how far the card can be pulled (px); the pull gets harder towards this limit
const REACH = 300;
const GIVE = 0.75;
const MAX_TILT = 14;
// spring back: position and tilt, both underdamped so the card bounces a few times
const SPRING = { k: 190, c: 10 };
const TILT_SPRING = { k: 130, c: 7 };
const CORD_WIDTH = 5;

const rubber = (d: number) => (d * GIVE * REACH) / (REACH + GIVE * d);
const unrubber = (x: number) => (REACH * x) / (GIVE * (REACH - Math.min(x, REACH - 1)));
const clamp = (v: number, limit: number) => Math.max(-limit, Math.min(limit, v));

export function ElasticTag({ className, style, children }: { className: string; style?: CSSProperties; children: ReactNode }) {
  const stage = useRef<HTMLDivElement>(null);
  const pin = useRef<HTMLSpanElement>(null);
  const pull = useRef<HTMLDivElement>(null);
  const cord = useRef<SVGLineElement>(null);
  const cordEdge = useRef<SVGLineElement>(null);
  const s = useRef({ x: 0, y: 0, r: 0, vx: 0, vy: 0, vr: 0, frame: 0, rest: 0, grab: null as null | { px: number; py: number } });

  function draw() {
    const box = stage.current?.getBoundingClientRect();
    const from = pin.current?.getBoundingClientRect();
    const to = pull.current?.querySelector("[data-tag-hole]")?.getBoundingClientRect();
    if (!box || !from || !to) return;
    const x1 = from.left + from.width / 2 - box.left;
    const y1 = from.top + from.height / 2 - box.top;
    const x2 = to.left + to.width / 2 - box.left;
    const y2 = to.top + to.height / 2 - box.top;
    const length = Math.hypot(x2 - x1, y2 - y1);
    const st = s.current;
    if (!st.grab && !st.frame) st.rest = length;
    // a stretched cord gets thinner
    const width = Math.max(1.5, CORD_WIDTH * Math.sqrt(Math.min(1, (st.rest || length) / (length || 1))));
    for (const [line, extra] of [
      [cordEdge.current, 3],
      [cord.current, 0],
    ] as const) {
      if (!line) continue;
      line.setAttribute("x1", String(x1));
      line.setAttribute("y1", String(y1));
      line.setAttribute("x2", String(x2));
      line.setAttribute("y2", String(y2));
      line.setAttribute("stroke-width", String(width + extra));
    }
  }

  function place() {
    const st = s.current;
    if (pull.current) pull.current.style.transform = `translate3d(${st.x}px, ${st.y}px, 0) rotate(${st.r}deg)`;
    draw();
  }

  function release() {
    const st = s.current;
    cancelAnimationFrame(st.frame);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      Object.assign(st, { x: 0, y: 0, r: 0, vx: 0, vy: 0, vr: 0, frame: 0 });
      place();
      return;
    }
    let last = performance.now();
    const step = (now: number) => {
      const dt = Math.min((now - last) / 1000, 1 / 30);
      last = now;
      st.vx += (-SPRING.k * st.x - SPRING.c * st.vx) * dt;
      st.vy += (-SPRING.k * st.y - SPRING.c * st.vy) * dt;
      st.vr += (-TILT_SPRING.k * st.r - TILT_SPRING.c * st.vr) * dt;
      st.x += st.vx * dt;
      st.y += st.vy * dt;
      st.r += st.vr * dt;
      const still = Math.abs(st.x) + Math.abs(st.y) + Math.abs(st.r) < 0.3 && Math.abs(st.vx) + Math.abs(st.vy) + Math.abs(st.vr) < 4;
      if (still) Object.assign(st, { x: 0, y: 0, r: 0, vx: 0, vy: 0, vr: 0, frame: 0 });
      else st.frame = requestAnimationFrame(step);
      place();
    };
    st.frame = requestAnimationFrame(step);
  }

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (e.pointerType === "touch" || e.button !== 0) return;
    e.preventDefault();
    const st = s.current;
    cancelAnimationFrame(st.frame);
    st.frame = 0;
    // caught in mid-swing: carry on from where the card is
    const pulled = Math.hypot(st.x, st.y);
    const raw = pulled ? unrubber(pulled) / pulled : 0;
    st.grab = { px: e.clientX - st.x * raw, py: e.clientY - st.y * raw };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.dataset.drag = "";
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    const st = s.current;
    if (!st.grab) return;
    const dx = e.clientX - st.grab.px;
    const dy = e.clientY - st.grab.py;
    const d = Math.hypot(dx, dy);
    const scale = d ? rubber(d) / d : 0;
    st.x = dx * scale;
    st.y = dy * scale;
    // the card hangs from its hole, so pulling it sideways tilts it
    st.r += (clamp(st.x * 0.05, MAX_TILT) - st.r) * 0.3;
    place();
  }

  function onPointerUp(e: PointerEvent<HTMLDivElement>) {
    const st = s.current;
    if (!st.grab) return;
    st.grab = null;
    delete e.currentTarget.dataset.drag;
    st.vx = st.vy = st.vr = 0;
    release();
  }

  useEffect(() => {
    // the cord follows the card through its entrance animation, then only when the layout changes
    const until = performance.now() + 1800;
    let frame = requestAnimationFrame(function follow(now) {
      draw();
      if (now < until) frame = requestAnimationFrame(follow);
    });
    const observer = new ResizeObserver(() => draw());
    if (stage.current) observer.observe(stage.current);
    const state = s.current;
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(state.frame);
      observer.disconnect();
    };
  }, []);

  return (
    <div ref={stage} className={className} style={style}>
      <div
        ref={pull}
        className={css.tagPull}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        {children}
      </div>
      <svg className={css.tagCord} aria-hidden="true">
        <line ref={cordEdge} />
        <line ref={cord} />
      </svg>
      <span ref={pin} className={css.tagPin} aria-hidden="true" />
    </div>
  );
}
