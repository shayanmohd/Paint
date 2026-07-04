export interface Tool {
  name: string,
  icon: string
}

export interface Layer {
  id: string;
  name: string;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
}

import type { PointerEvent } from "react";

export interface PointEvent {
  x: number;
  y: number;
  pressure: number;
  tiltX: number;
  tiltY: number;
  pointerType: PointerEvent<HTMLCanvasElement>["pointerType"];
  timestamp: number;
}
