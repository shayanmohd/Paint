import "./App.css";
import { tools as tool, colorPlatte as colorsList } from "./bin/data";
import { useState, useEffect, useLayoutEffect, useRef } from "react";
import { PointEvent, Tool, Layer } from "./interfaces/types";
import { useDrawVariables } from "./helpers/useDrawVariables";
import { useDrawShapes } from "./helpers/useDrawShapes";
import Capitalize from "./utils/Capitalize";
import JSZip from "jszip";
import { saveAs } from "file-saver";
import axios from "axios";

type Rect = { x: number; y: number; w: number; h: number };
type HandleName = "tl" | "tr" | "bl" | "br";
type SelectMode = "none" | "selecting" | "selected" | "resizing" | "moving";
type HistoryEntry = { layerId: string; data: ImageData };

declare global {
  interface ScreenOrientation {
    lock(
      orientation: OrientationLockType
    ): Promise<void>;
    unlock(): void;
  }

  type OrientationLockType =
    | "any"
    | "natural"
    | "landscape"
    | "portrait"
    | "portrait-primary"
    | "portrait-secondary"
    | "landscape-primary"
    | "landscape-secondary";
}

function App() {
  const [tools, setTools] = useState<Tool[]>([]);
  const [startTimestamp, setStartTimestamp] = useState<number | null>(null);
  const [startPoint, setStartPoint] = useState<PointEvent | undefined>();
  const [colorPlatte, setColorPlatte] = useState<string[]>([]);
  const [cursorStyle, setCursorStyle] = useState<string>("/tools/brush.svg");
  const [hoverCursor, setHoverCursor] = useState<string>("");

  const [brushColor, setBrushColor] = useState<string>("#000");
  const [bucketColor, setBucketColor] = useState<string>("#000");

  const [opacity, setOpacity] = useState<number>(1);
  const [isDrawing, setIsDrawing] = useState<boolean>(false);
  const [brushSize, setBrushSize] = useState("15");
  const [eraserSize, setEraserSize] = useState("10");
  const [selectTool, setSelectTool] = useState<string>("brush");
  const [actions, setActions] = useState<any[]>([]);
  const [currentPoints, setCurrentPoints] = useState<PointEvent[]>([]);
  const { canvas, ctx, snapShot } = useDrawVariables();
  const currentSize = selectTool === "eraser" ? eraserSize : brushSize;

  // --- layers ---
  const displayCtx = useRef<CanvasRenderingContext2D | null>(null);
  const layersRef = useRef<Layer[]>([]);
  const [layers, setLayers] = useState<Layer[]>([]);
  const [activeLayerId, setActiveLayerId] = useState<string>("");
  const layerCounter = useRef(1);

  // --- smudge ---
  const smudgeBrush = useRef<HTMLCanvasElement | null>(null);
  const smudgeLast = useRef<{ x: number; y: number } | null>(null);

  // --- selection ---
  const selectMode = useRef<SelectMode>("none");
  const selectionRect = useRef<Rect | null>(null);
  const selectionImage = useRef<HTMLCanvasElement | null>(null);
  const selectionLayerId = useRef<string>("");
  const selectionPreSnapshot = useRef<ImageData | null>(null);
  const resizeHandle = useRef<HandleName | null>(null);
  const dragOffset = useRef<{ dx: number; dy: number }>({ dx: 0, dy: 0 });
  const HANDLE_SIZE = 10 * (window.devicePixelRatio || 1);

  // --- undo/redo stacks ---
  const [undoStack, setUndoStack] = useState<HistoryEntry[]>([]);
  const [redoStack, setRedoStack] = useState<HistoryEntry[]>([]);

  const activeColor = selectTool === "bucket" ? bucketColor : brushColor;

  const { drawCircle, drawLine, drawRectangle, drawEraser, drawTriangle } =
    useDrawShapes(ctx, activeColor, startPoint, currentSize);

  const getCanvasCoords = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!canvas.current) return { x: 0, y: 0 };
    const rect = canvas.current.getBoundingClientRect();
    const scaleX = canvas.current.width / rect.width;
    const scaleY = canvas.current.height / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  };

  useEffect(() => {
    const hasReloaded = sessionStorage.getItem("hasReloadedLandscape");
    const handleOrientationChange = () => {
      const isLandscape = window.matchMedia("(orientation: landscape)").matches;
      if (!isLandscape && !hasReloaded) {
        sessionStorage.setItem("hasReloadedLandscape", "true");
        window.location.reload();
      }
    };
    window.addEventListener("orientationchange", handleOrientationChange);
    return () => {
      window.removeEventListener("orientationchange", handleOrientationChange);
    };
  }, []);

  useEffect(() => {
    setTools(tool);
    setColorPlatte(colorsList);
  }, []);

  useEffect(() => {
    const lockOrientation = async () => {
      try {
        if (screen.orientation && typeof screen.orientation.lock === "function") {
          await screen.orientation.lock("landscape");
        }
      } catch (error) {
        console.error("Could not lock screen orientation:", error);
      }
    };

    lockOrientation();

    // The cleanup function will unlock the orientation when the component unmounts
    return () => {
      if (screen.orientation && typeof screen.orientation.unlock === "function") {
        screen.orientation.unlock();
      }
    };
  }, []);

  // ---------------------------
  // Layer helpers
  // ---------------------------
  const createLayer = (name: string): Layer => {
    const c = document.createElement("canvas");
    c.width = canvas.current!.width;
    c.height = canvas.current!.height;
    const lctx = c.getContext("2d")!;
    lctx.lineJoin = "round";
    lctx.lineCap = "round";
    return { id: crypto.randomUUID(), name, canvas: c, ctx: lctx };
  };

  const getActiveLayer = () =>
    layersRef.current.find((l) => l.id === activeLayerId);

  const compositeLayers = () => {
    if (!displayCtx.current || !canvas.current) return;
    const dctx = displayCtx.current;
    dctx.save();
    dctx.globalAlpha = 1;
    dctx.fillStyle = "white";
    dctx.fillRect(0, 0, canvas.current.width, canvas.current.height);
    for (const layer of layersRef.current) {
      dctx.drawImage(layer.canvas, 0, 0);
    }
    dctx.restore();
  };

  const drawSelectionOverlay = () => {
    if (!displayCtx.current) return;
    const r = selectionRect.current;
    if (!r) return;
    const dctx = displayCtx.current;
    dctx.save();
    // floating image (if captured)
    if (selectionImage.current && selectMode.current !== "selecting") {
      dctx.drawImage(selectionImage.current, r.x, r.y, r.w, r.h);
    }
    // dashed marquee
    dctx.lineWidth = 1;
    dctx.setLineDash([6, 4]);
    dctx.strokeStyle = "#000";
    dctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w, r.h);
    dctx.setLineDash([]);
    // corner handles
    if (selectMode.current !== "selecting" && selectMode.current !== "none") {
      const hs = HANDLE_SIZE;
      const corners = getHandleRects(r);
      dctx.fillStyle = "#fff";
      dctx.strokeStyle = "#000";
      for (const key of Object.keys(corners) as HandleName[]) {
        const c = corners[key];
        dctx.fillRect(c.x, c.y, hs, hs);
        dctx.strokeRect(c.x + 0.5, c.y + 0.5, hs, hs);
      }
    }
    dctx.restore();
  };

  const getHandleRects = (r: Rect): Record<HandleName, Rect> => {
    const hs = HANDLE_SIZE;
    return {
      tl: { x: r.x - hs / 2, y: r.y - hs / 2, w: hs, h: hs },
      tr: { x: r.x + r.w - hs / 2, y: r.y - hs / 2, w: hs, h: hs },
      bl: { x: r.x - hs / 2, y: r.y + r.h - hs / 2, w: hs, h: hs },
      br: { x: r.x + r.w - hs / 2, y: r.y + r.h - hs / 2, w: hs, h: hs },
    };
  };

  const hitTestHandle = (px: number, py: number): HandleName | null => {
    const r = selectionRect.current;
    if (!r) return null;
    const handles = getHandleRects(r);
    for (const key of Object.keys(handles) as HandleName[]) {
      const h = handles[key];
      if (px >= h.x && px <= h.x + h.w && py >= h.y && py <= h.y + h.h)
        return key;
    }
    return null;
  };

  const render = () => {
    compositeLayers();
    drawSelectionOverlay();
  };

  const commitSelection = () => {
    if (
      !selectionImage.current ||
      !selectionRect.current ||
      selectMode.current === "none" ||
      selectMode.current === "selecting"
    ) {
      selectMode.current = "none";
      selectionRect.current = null;
      selectionImage.current = null;
      selectionPreSnapshot.current = null;
      return;
    }
    const layer = layersRef.current.find((l) => l.id === selectionLayerId.current);
    if (layer) {
      const r = selectionRect.current;
      layer.ctx.drawImage(selectionImage.current, r.x, r.y, r.w, r.h);
      saveState(layer.id);
    }
    selectMode.current = "none";
    selectionRect.current = null;
    selectionImage.current = null;
    selectionPreSnapshot.current = null;
    render();
  };

  const cancelSelection = () => {
    const layer = layersRef.current.find(
      (l) => l.id === selectionLayerId.current
    );
    if (layer && selectionPreSnapshot.current) {
      layer.ctx.putImageData(selectionPreSnapshot.current, 0, 0);
    }
    selectMode.current = "none";
    selectionRect.current = null;
    selectionImage.current = null;
    selectionPreSnapshot.current = null;
    render();
  };

  // Setup display canvas, create initial layer, push initial snapshot
  useLayoutEffect(() => {
    if (!canvas.current) return;
    const ratio = window.devicePixelRatio || 1;
    const width = canvas.current.clientWidth;
    const height = canvas.current.clientHeight;
    canvas.current.width = width * ratio;
    canvas.current.height = height * ratio;

    displayCtx.current = canvas.current.getContext("2d");

    if (layersRef.current.length === 0) {
      const base = createLayer("Layer 1");
      layersRef.current = [base];
      setLayers([base]);
      setActiveLayerId(base.id);
      ctx.current = base.ctx;

      try {
        const initial = base.ctx.getImageData(
          0,
          0,
          base.canvas.width,
          base.canvas.height
        );
        setUndoStack((prev) =>
          prev.length === 0 ? [{ layerId: base.id, data: initial }] : prev
        );
      } catch (err) {
        console.warn("Couldn't capture initial canvas snapshot:", err);
      }
    }
    compositeLayers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvas]);

  // keep ctx.current pointing at the active layer so useDrawShapes operates on it
  useEffect(() => {
    const layer = layersRef.current.find((l) => l.id === activeLayerId);
    if (layer) ctx.current = layer.ctx;
  }, [activeLayerId, layers, ctx]);

  const addLayer = () => {
    if (!canvas.current) return;
    commitSelection();
    layerCounter.current += 1;
    const layer = createLayer(`Layer ${layerCounter.current}`);
    layersRef.current = [...layersRef.current, layer];
    setLayers(layersRef.current);
    setActiveLayerId(layer.id);
    try {
      const initial = layer.ctx.getImageData(
        0,
        0,
        layer.canvas.width,
        layer.canvas.height
      );
      setUndoStack((prev) => [...prev, { layerId: layer.id, data: initial }]);
      setRedoStack([]);
    } catch (err) {
      console.warn("addLayer snapshot failed:", err);
    }
    render();
  };

  const moveLayer = (id: string, dir: -1 | 1) => {
    commitSelection();
    const idx = layersRef.current.findIndex((l) => l.id === id);
    const target = idx + dir;
    if (idx < 0 || target < 0 || target >= layersRef.current.length) return;
    const next = [...layersRef.current];
    [next[idx], next[target]] = [next[target], next[idx]];
    layersRef.current = next;
    setLayers(next);
    render();
  };

  const onSelectTool = (name: string) => {
    if (selectTool === "select" && name.toLowerCase() !== "select") {
      commitSelection();
    }
    setSelectTool(name.toLowerCase());
    setHoverCursor("");
    if (name.toLowerCase() === "brush") setCursorStyle("/tools/brush.svg");
    else if (name.toLowerCase() === "eraser") setCursorStyle("/eraser.svg");
    else if (name.toLowerCase() === "bucket") setCursorStyle("/bucket.svg");
    else setCursorStyle("");
  };

  const hexToRgba = (hex: string, alpha = 255) => {
    if (!hex || hex[0] !== "#") return [0, 0, 0, alpha];
    const bigint = parseInt(
      hex.slice(1).length === 3
        ? hex
          .slice(1)
          .split("")
          .map((ch) => ch + ch)
          .join("")
        : hex.slice(1),
      16
    );
    const r = (bigint >> 16) & 255;
    const g = (bigint >> 8) & 255;
    const b = bigint & 255;
    return [r, g, b, alpha];
  };

  // ---------------------------
  // Flood Fill & Dilate
  // ---------------------------
  const scanlineFloodFill = (
    ctx: CanvasRenderingContext2D,
    startX: number,
    startY: number,
    fillColor: number[],
    tolerance = 100
  ): { filledPixels: number; filledPercent: number } => {
    const canvasWidth = ctx.canvas.width;
    const canvasHeight = ctx.canvas.height;

    startX = Math.max(0, Math.min(canvasWidth - 1, startX));
    startY = Math.max(0, Math.min(canvasHeight - 1, startY));

    const imageData = ctx.getImageData(0, 0, canvasWidth, canvasHeight);
    const data = imageData.data;
    const pixelCount = canvasWidth * canvasHeight;
    const idx = (x: number, y: number) => (y * canvasWidth + x) * 4;

    const startPos = idx(startX, startY);
    const startColor = [
      data[startPos],
      data[startPos + 1],
      data[startPos + 2],
      data[startPos + 3],
    ];

    const colorsEqualWithinTolerance = (c1: number[], c2: number[]) => {
      for (let i = 0; i < 4; i++)
        if (Math.abs(c1[i] - c2[i]) > tolerance) return false;
      return true;
    };
    if (colorsEqualWithinTolerance(startColor, fillColor))
      return { filledPixels: 0, filledPercent: 0 };

    const matchStart = (x: number, y: number) => {
      const p = idx(x, y);
      for (let i = 0; i < 4; i++)
        if (Math.abs(data[p + i] - startColor[i]) > tolerance) return false;
      return true;
    };

    const stack: { x: number; y: number }[] = [];
    stack.push({ x: startX, y: startY });

    let filledPixels = 0;
    while (stack.length) {
      const { x: xSeed, y: ySeed } = stack.pop()!;
      let x = xSeed;

      while (x >= 0 && matchStart(x, ySeed)) x--;
      x++;
      let spanUp = false;
      let spanDown = false;

      for (; x < canvasWidth && matchStart(x, ySeed); x++) {
        const p = idx(x, ySeed);
        data[p] = fillColor[0];
        data[p + 1] = fillColor[1];
        data[p + 2] = fillColor[2];
        data[p + 3] = fillColor[3];
        filledPixels++;

        if (ySeed > 0) {
          if (matchStart(x, ySeed - 1)) {
            if (!spanUp) {
              stack.push({ x: x, y: ySeed - 1 });
              spanUp = true;
            }
          } else spanUp = false;
        }
        if (ySeed < canvasHeight - 1) {
          if (matchStart(x, ySeed + 1)) {
            if (!spanDown) {
              stack.push({ x: x, y: ySeed + 1 });
              spanDown = true;
            }
          } else spanDown = false;
        }
      }
    }

    ctx.putImageData(imageData, 0, 0);
    const filledPercent = (filledPixels / pixelCount) * 100;
    return { filledPixels, filledPercent };
  };

  // ---------------------------
  // Undo/Redo helpers
  // ---------------------------
  const saveState = (layerId?: string) => {
    const id = layerId ?? activeLayerId;
    const layer = layersRef.current.find((l) => l.id === id);
    if (!layer) return;
    try {
      const snapshot = layer.ctx.getImageData(
        0,
        0,
        layer.canvas.width,
        layer.canvas.height
      );
      setUndoStack((prev) => [...prev, { layerId: id, data: snapshot }]);
      // new action invalidates redo history
      setRedoStack([]);
    } catch (err) {
      console.warn("saveState failed:", err);
    }
  };

  const findPrevStateForLayer = (
    stack: HistoryEntry[],
    layerId: string,
    beforeIndex: number
  ) => {
    for (let i = beforeIndex - 1; i >= 0; i--) {
      if (stack[i].layerId === layerId) return stack[i].data;
    }
    return null;
  };

  const handleUndo = () => {
    // If a selection is currently floating, undo just cancels it
    if (selectionImage.current && selectMode.current !== "selecting") {
      cancelSelection();
      return;
    }
    if (undoStack.length <= 1) return;

    const currentState = undoStack[undoStack.length - 1];
    const previousState = findPrevStateForLayer(
      undoStack,
      currentState.layerId,
      undoStack.length - 1
    );

    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((prev) => [...prev, currentState]);

    try {
      const layer = layersRef.current.find((l) => l.id === currentState.layerId);
      if (layer) {
        if (previousState) layer.ctx.putImageData(previousState, 0, 0);
        else layer.ctx.clearRect(0, 0, layer.canvas.width, layer.canvas.height);
      }
      render();
    } catch (err) {
      console.warn("handleUndo putImageData failed:", err);
    }

    // پیدا کردن آخرین اکشن واقعی
    const lastRealAction = actions
      .slice()
      .reverse()
      .find((a) => !["undo", "redo"].includes(a.action_type));

    setActions((prev) => [
      ...prev,
      {
        id: crypto.randomUUID(),
        order: prev.length + 1,
        action_type: "undo",
        target_action_id: lastRealAction?.id || null,
        timestamp: Date.now(),
      },
    ]);
  };


  const handleRedo = () => {
    // Floating selection must be dropped first; committing would clear the
    // redo stack via saveState, so cancel (restore pre-selection pixels).
    if (selectionImage.current && selectMode.current !== "selecting") {
      cancelSelection();
    }
    if (redoStack.length === 0) return;

    const nextState = redoStack[redoStack.length - 1];

    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((prev) => [...prev, nextState]);

    try {
      const layer = layersRef.current.find((l) => l.id === nextState.layerId);
      if (layer) layer.ctx.putImageData(nextState.data, 0, 0);
      render();
    } catch (err) {
      console.warn("handleRedo putImageData failed:", err);
    }

    // پیدا کردن آخرین undo برای وصل شدن
    const lastUndo = actions
      .slice()
      .reverse()
      .find((a) => a.action_type === "undo");

    setActions((prev) => [
      ...prev,
      {
        id: crypto.randomUUID(),
        order: prev.length + 1,
        action_type: "redo",
        target_action_id: lastUndo?.target_action_id || null,
        timestamp: Date.now(),
      },
    ]);
  };

  // ---------------------------
  // Smudge helpers
  // ---------------------------
  const smudgePickup = (layer: Layer, x: number, y: number, size: number) => {
    const brush = smudgeBrush.current!;
    const bctx = brush.getContext("2d")!;
    bctx.clearRect(0, 0, size, size);
    bctx.drawImage(
      layer.canvas,
      x - size / 2,
      y - size / 2,
      size,
      size,
      0,
      0,
      size,
      size
    );
  };

  const smudgeStep = (layer: Layer, x: number, y: number, size: number) => {
    const lctx = layer.ctx;
    lctx.save();
    lctx.beginPath();
    lctx.arc(x, y, size / 2, 0, Math.PI * 2);
    lctx.clip();
    lctx.globalAlpha = opacity;
    lctx.drawImage(smudgeBrush.current!, x - size / 2, y - size / 2);
    lctx.restore();
    smudgePickup(layer, x, y, size);
  };

  // ---------------------------
  // Pointer Handlers
  // ---------------------------
  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    (e.target as HTMLCanvasElement).setPointerCapture(e.pointerId);
    const activeLayer = getActiveLayer();
    if (!ctx.current || !canvas.current || !activeLayer) return;

    const coords = getCanvasCoords(e);

    // ----- Selection tool -----
    if (selectTool === "select") {
      if (selectMode.current === "selected") {
        const handle = hitTestHandle(coords.x, coords.y);
        if (handle) {
          selectMode.current = "resizing";
          resizeHandle.current = handle;
          setIsDrawing(true);
          return;
        }
        const r = selectionRect.current;
        if (
          r &&
          coords.x >= r.x &&
          coords.x <= r.x + r.w &&
          coords.y >= r.y &&
          coords.y <= r.y + r.h
        ) {
          selectMode.current = "moving";
          dragOffset.current = { dx: coords.x - r.x, dy: coords.y - r.y };
          setIsDrawing(true);
          return;
        }
        // click outside selection: commit current selection, then start a new one
        commitSelection();
      }
      selectMode.current = "selecting";
      selectionRect.current = { x: coords.x, y: coords.y, w: 0, h: 0 };
      selectionLayerId.current = activeLayer.id;
      setStartPoint({
        x: coords.x,
        y: coords.y,
        pressure: e.pressure,
        tiltX: e.tiltX,
        tiltY: e.tiltY,
        pointerType: e.pointerType,
        timestamp: Date.now(),
      });
      setIsDrawing(true);
      render();
      return;
    }

    // ----- Bucket: fill active layer immediately -----
    if (selectTool === "bucket") {
      const x = Math.floor(coords.x);
      const y = Math.floor(coords.y);
      const a = Math.round(opacity * 255);
      const fillColor = hexToRgba(bucketColor, a);
      const tolerance = 100;

      const start = Date.now();
      const { filledPixels, filledPercent } = scanlineFloodFill(
        activeLayer.ctx,
        x,
        y,
        fillColor,
        tolerance
      );

      render();
      saveState();

      // register action (use prev length to compute order inside callback to avoid stale value)
      const actionId = crypto.randomUUID();

      setActions((prev) => [
        ...prev,
        {
          id: actionId,
          order: prev.length + 1,
          action_type: "fill",
          layer_id: activeLayer.id,
          color: bucketColor,
          opacity,
          point: { x, y },
          area_pixels: filledPixels,
          area_percent: Number(filledPercent.toFixed(2)),
          timestamp: Date.now(),
          elapsed_ms: Date.now() - start,
          tolerance,
        },
      ]);

      return;
    }

    // ----- Smudge: pick up initial brush sample -----
    if (selectTool === "smudge") {
      const size = Math.max(2, parseInt(brushSize));
      const brush = document.createElement("canvas");
      brush.width = size;
      brush.height = size;
      smudgeBrush.current = brush;
      smudgePickup(activeLayer, coords.x, coords.y, size);
      smudgeLast.current = { x: coords.x, y: coords.y };
      setIsDrawing(true);
      setStartTimestamp(Date.now());
      setCurrentPoints([
        {
          x: coords.x,
          y: coords.y,
          pressure: e.pressure,
          tiltX: e.tiltX,
          tiltY: e.tiltY,
          pointerType: e.pointerType,
          timestamp: Date.now(),
        },
      ]);
      return;
    }

    // ----- Drawing tools: begin action (state saved on pointerUp) -----
    setIsDrawing(true);
    ctx.current.beginPath();
    snapShot.current = activeLayer.ctx.getImageData(
      0,
      0,
      activeLayer.canvas.width,
      activeLayer.canvas.height
    );

    const { x, y } = coords;
    const point: PointEvent = {
      x,
      y,
      pressure: e.pressure,
      tiltX: e.tiltX,
      tiltY: e.tiltY,
      pointerType: e.pointerType,
      timestamp: Date.now(),
    };
    setStartPoint(point);
    setStartTimestamp(Date.now());
    setCurrentPoints([point]);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    if (!canvas.current) return;

    const { x, y } = getCanvasCoords(e);

    // hover cursor for selection tool (runs even when not dragging)
    if (selectTool === "select") {
      let cur = "crosshair";
      const r = selectionRect.current;
      if (r && selectMode.current !== "none") {
        const handle = hitTestHandle(x, y);
        if (handle === "tl" || handle === "br") cur = "nwse-resize";
        else if (handle === "tr" || handle === "bl") cur = "nesw-resize";
        else if (
          selectMode.current !== "selecting" &&
          x >= r.x &&
          x <= r.x + r.w &&
          y >= r.y &&
          y <= r.y + r.h
        )
          cur = "move";
      }
      if (cur !== hoverCursor) setHoverCursor(cur);
    } else if (hoverCursor) {
      setHoverCursor("");
    }

    if (!isDrawing || !ctx.current) return;
    const activeLayer = getActiveLayer();
    if (!activeLayer) return;
    const point: PointEvent = {
      x,
      y,
      pressure: e.pressure,
      tiltX: e.tiltX,
      tiltY: e.tiltY,
      pointerType: e.pointerType,
      timestamp: Date.now(),
    };

    // ----- Selection tool -----
    if (selectTool === "select") {
      if (selectMode.current === "selecting" && startPoint) {
        selectionRect.current = {
          x: Math.min(startPoint.x, x),
          y: Math.min(startPoint.y, y),
          w: Math.abs(x - startPoint.x),
          h: Math.abs(y - startPoint.y),
        };
      } else if (selectMode.current === "moving" && selectionRect.current) {
        const r = selectionRect.current;
        selectionRect.current = {
          x: x - dragOffset.current.dx,
          y: y - dragOffset.current.dy,
          w: r.w,
          h: r.h,
        };
      } else if (selectMode.current === "resizing" && selectionRect.current) {
        const r = selectionRect.current;
        let left = r.x,
          top = r.y,
          right = r.x + r.w,
          bottom = r.y + r.h;
        const h = resizeHandle.current;
        if (h === "tl" || h === "bl") left = x;
        if (h === "tr" || h === "br") right = x;
        if (h === "tl" || h === "tr") top = y;
        if (h === "bl" || h === "br") bottom = y;
        selectionRect.current = {
          x: Math.min(left, right),
          y: Math.min(top, bottom),
          w: Math.max(1, Math.abs(right - left)),
          h: Math.max(1, Math.abs(bottom - top)),
        };
      }
      render();
      return;
    }

    // ----- Smudge: incremental smear along path -----
    if (selectTool === "smudge") {
      const size = Math.max(2, parseInt(brushSize));
      const last = smudgeLast.current!;
      const dx = x - last.x;
      const dy = y - last.y;
      const dist = Math.hypot(dx, dy);
      const step = Math.max(1, size / 4);
      const steps = Math.max(1, Math.floor(dist / step));
      for (let i = 1; i <= steps; i++) {
        const sx = last.x + (dx * i) / steps;
        const sy = last.y + (dy * i) / steps;
        smudgeStep(activeLayer, sx, sy, size);
      }
      smudgeLast.current = { x, y };
      setCurrentPoints((prev) => [...prev, point]);
      render();
      return;
    }

    // ----- Brush / Eraser / Shapes -----
    if (!snapShot.current) return;
    ctx.current.putImageData(snapShot.current, 0, 0);
    ctx.current.globalAlpha = opacity;

    switch (selectTool) {
      case "brush":
        drawLine(point);
        break;
      case "rectangle":
        drawRectangle(point);
        break;
      case "circle":
        drawCircle(point);
        break;
      case "triangle":
        drawTriangle(point);
        break;
      case "eraser":
        drawEraser(point);
        break;
    }

    render();
    setCurrentPoints((prev) => [...prev, point]);
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    (e.target as HTMLCanvasElement).releasePointerCapture(e.pointerId);
    setIsDrawing(false);
    const activeLayer = getActiveLayer();
    if (!canvas.current || !ctx.current || !activeLayer) return;

    // ----- Selection tool -----
    if (selectTool === "select") {
      if (selectMode.current === "selecting") {
        const r = selectionRect.current;
        if (!r || r.w < 2 || r.h < 2) {
          selectMode.current = "none";
          selectionRect.current = null;
          render();
          return;
        }
        // capture pixels from active layer and clear them (floating selection)
        const img = document.createElement("canvas");
        img.width = Math.round(r.w);
        img.height = Math.round(r.h);
        img
          .getContext("2d")!
          .drawImage(activeLayer.canvas, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
        selectionImage.current = img;
        selectionPreSnapshot.current = activeLayer.ctx.getImageData(
          0,
          0,
          activeLayer.canvas.width,
          activeLayer.canvas.height
        );
        activeLayer.ctx.clearRect(r.x, r.y, r.w, r.h);
        selectMode.current = "selected";
        render();
      } else if (
        selectMode.current === "resizing" ||
        selectMode.current === "moving"
      ) {
        selectMode.current = "selected";
        resizeHandle.current = null;
        render();
      }
      return;
    }

    // ----- Smudge -----
    if (selectTool === "smudge") {
      smudgeBrush.current = null;
      smudgeLast.current = null;
      const actionId = crypto.randomUUID();
      setActions((prev) => [
        ...prev,
        {
          id: actionId,
          order: prev.length + 1,
          action_type: "smudge",
          layer_id: activeLayer.id,
          line_width: parseInt(brushSize),
          points: currentPoints,
          timestamp_start: startTimestamp,
          timestamp_end: Date.now(),
        },
      ]);
      saveState();
      setCurrentPoints([]);
      setStartTimestamp(null);
      return;
    }

    if (!startPoint) return;

    const { x: endX, y: endY } = getCanvasCoords(e);
    const endPoint: PointEvent = {
      x: endX,
      y: endY,
      pressure: e.pressure,
      tiltX: e.tiltX,
      tiltY: e.tiltY,
      pointerType: e.pointerType,
      timestamp: Date.now(),
    };

    ctx.current.globalAlpha = 1;

    let shapeMeta: any = {
      order: actions.length + 1,
      layer_id: activeLayer.id,
      action_type:
        selectTool === "brush"
          ? "drawLine"
          : selectTool === "eraser"
            ? "drawEraser"
            : `draw${selectTool.charAt(0).toUpperCase() + selectTool.slice(1)}`,
      color: activeColor,
      opacity,
      line_width: parseInt(currentSize),
      timestamp_start: startTimestamp,
      timestamp_end: Date.now(),
      pressure: endPoint.pressure,
    };

    switch (selectTool) {
      case "brush":
      case "eraser":
        shapeMeta.points = currentPoints;
        break;
      case "triangle":
        shapeMeta.points = [
          startPoint,
          endPoint,
          { x: startPoint.x * 2 - endPoint.x, y: endPoint.y },
        ];
        break;
      case "rectangle":
        shapeMeta.points = [
          startPoint,
          { x: endPoint.x, y: startPoint.y },
          endPoint,
          { x: startPoint.x, y: endPoint.y },
        ];
        break;
      case "circle":
        const radius = Math.sqrt(
          Math.pow(startPoint.x - endPoint.x, 2) +
          Math.pow(startPoint.y - endPoint.y, 2)
        );
        shapeMeta.center = startPoint;
        shapeMeta.radius = radius;
        break;
    }

    if (selectTool !== "bucket") {
      // add action and save current canvas as new state in undo stack
      const actionId = crypto.randomUUID();
      shapeMeta.id = actionId;

      setActions((prev) => [...prev, shapeMeta]);

      saveState();
    }
    setCurrentPoints([]);
    setStartTimestamp(null);
  };

  const onSelectColor = (c: string) => {
    if (selectTool === "bucket") setBucketColor(c);
    else setBrushColor(c);
  };

  return (
    <>
      <div className="h-screen bg-[#F5F5F5] flex items-center">
        <div className="toolbar w-[32%] lg:w-[20%] p-4 md:px-6 h-full bg-white overflow-y-auto">
          <ul className="list-none">
            {tools.map((tool, index) => (
              <li
                className="flex gap-4 my-2 group cursor-pointer items-center"
                key={index}
                onClick={() => onSelectTool(tool.name)}
              >
                <i
                  dangerouslySetInnerHTML={{ __html: tool.icon }}
                  className={`toolIcon ${Capitalize(selectTool) === tool.name ? "active" : ""
                    }`}
                />
                <span
                  className="text-[20px] text-gray-600 group-hover:text-[#764abc]"
                  style={
                    Capitalize(selectTool) === tool.name
                      ? {
                        color: "rgb(118 74 188 / var(--tw-bg-opacity))",
                        fontWeight: "bolder",
                      }
                      : {}
                  }
                >
                  {tool.name}
                </span>
              </li>
            ))}
          </ul>

          <div className="size mt-4">
            {!["eraser", "bucket", "select"].includes(selectTool) && (
              <>
                <label className="block mb-2 text-gray-700 font-medium">
                  Brush Size: {brushSize}
                </label>
                <input
                  type="range"
                  min="1"
                  max="100"
                  value={brushSize}
                  className="range-slider"
                  onChange={(e) => setBrushSize(e.target.value)}
                />
              </>
            )}

            {selectTool === "eraser" && (
              <>
                <label className="block mb-2 text-gray-700 font-medium">
                  Eraser Size: {eraserSize}
                </label>
                <input
                  type="range"
                  min="1"
                  max="100"
                  value={eraserSize}
                  className="range-slider"
                  onChange={(e) => setEraserSize(e.target.value)}
                />
              </>
            )}
          </div>

          <div className="opacity-slider mt-4">
            <label className="block mb-2 text-gray-700 font-medium">
              Opacity: {(opacity * 100).toFixed(0)}%
            </label>
            <input
              type="range"
              min="0.1"
              max="1"
              step="0.1"
              value={opacity}
              onChange={(e) => setOpacity(parseFloat(e.target.value))}
              className="range-slider"
            />
          </div>

          {!["eraser", "smudge", "select"].includes(selectTool) && (
            <div className="color-plate mt-4">
              <div className="flex justify-between gap-5 mb-4">
                Current Color:
                <div className="border-[#4A98F7] border-solid border-2 p-1 rounded-[50%] cursor-pointer h-fit">
                  <p
                    className="rounded-[50%] border border-solid w-7 h-7"
                    style={{ backgroundColor: activeColor }}
                  ></p>
                </div>
              </div>
              <ul className="list-none flex gap-1 flex-wrap">
                {colorPlatte.map((c, index) => (
                  <li
                    className="rounded-[50%] border-[#adadad] border border-solid w-5 h-5 cursor-pointer"
                    key={index}
                    style={{ backgroundColor: c }}
                    onClick={() => onSelectColor(c)}
                  />
                ))}
              </ul>
            </div>
          )}

          {/* Layers panel */}
          <div className="layers mt-5">
            <div className="flex justify-between items-center mb-2">
              <span className="text-gray-700 font-medium">Layers</span>
              <button
                className="px-2 py-1 text-sm rounded bg-[#764abc] text-white"
                onClick={addLayer}
              >
                + Add
              </button>
            </div>
            <ul className="list-none border border-solid border-gray-200 rounded max-h-40 overflow-y-auto">
              {[...layers].reverse().map((layer) => {
                const idx = layers.findIndex((l) => l.id === layer.id);
                return (
                  <li
                    key={layer.id}
                    className={`flex justify-between items-center px-2 py-1 cursor-pointer border-b border-solid border-gray-100 ${
                      layer.id === activeLayerId
                        ? "bg-[#ece3fa] text-[#764abc] font-bold"
                        : "text-gray-600"
                    }`}
                    onClick={() => {
                      commitSelection();
                      setActiveLayerId(layer.id);
                    }}
                  >
                    <span className="truncate">{layer.name}</span>
                    <span className="flex gap-1">
                      <button
                        className="px-1 text-xs rounded bg-gray-200 text-black disabled:opacity-30"
                        disabled={idx >= layers.length - 1}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          moveLayer(layer.id, 1);
                        }}
                      >
                        ▲
                      </button>
                      <button
                        className="px-1 text-xs rounded bg-gray-200 text-black disabled:opacity-30"
                        disabled={idx <= 0}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          moveLayer(layer.id, -1);
                        }}
                      >
                        ▼
                      </button>
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>

          {/* Undo / Redo buttons */}
          <div className="mt-5 flex gap-2">
            <button
              className="px-4 py-2 rounded-lg bg-gray-200 text-black border border-solid"
              onClick={handleUndo}
            >
              Undo
            </button>
            <button
              className="px-4 py-2 rounded-lg bg-gray-200 text-black border border-solid"
              onClick={handleRedo}
            >
              Redo
            </button>
          </div>

          <div className="mt-5">
            <button
              className="px-4 py-3 my-2 rounded-lg bg-[#764abc] text-white border-[#764abc] border-2 border-solid"
              onClick={async () => {
                if (!canvas.current) return;

                commitSelection();
                compositeLayers();

                const zip = new JSZip();

                // ---- Save final image ----
                const imageData = canvas.current.toDataURL("image/png");
                const imgBase64 = imageData.split(",")[1];
                zip.file("drawing.png", imgBase64, { base64: true });

                // ---- Save actions metadata ----
                const metadata = JSON.stringify(actions, null, 2);
                zip.file("drawing_metadata.json", metadata);

                // ---- Save history (undo/redo) ----
                // const serializeHistory = (stack: ImageData[]) => {
                //   if (!canvas.current) return [];
                //   const tempCanvas = document.createElement("canvas");
                //   const tempCtx = tempCanvas.getContext("2d")!;
                //   tempCanvas.width = canvas.current.width;
                //   tempCanvas.height = canvas.current.height;
                //
                //   return stack.map((imgData) => {
                //     tempCtx.putImageData(imgData, 0, 0);
                //     return tempCanvas.toDataURL("image/png"); // Base64
                //   });
                // };

                // const history = {
                //   undoStack: serializeHistory(undoStack),
                //   redoStack: serializeHistory(redoStack),
                // };

                // zip.file("history.json", JSON.stringify(history, null, 2));

                // ---- Generate ZIP ----
                const content = await zip.generateAsync({ type: "blob" });
                saveAs(content, `drawing_${Date.now()}.zip`);

                try {
                  const formData = new FormData();
                  formData.append("zip", content, `drawing_${Date.now()}.zip`);
                  const response = await axios.post(
                    "https://518aadf6-7e4e-4624-8f09-4779bda0efd1-00-4d6tp3ts7ghm.worf.replit.dev/upload-zip",
                    formData,
                    {
                      headers: { "Content-Type": "multipart/form-data" },
                    }
                  );
                  console.log("Upload successful, file ID:", response.data.fileId);
                  alert("File uploaded on drive!");
                } catch (error) {
                  console.error("Upload error:", error);
                  alert("Error found while uploading!");
                }
              }}

            >
              Download ZIP
            </button>
          </div>
        </div>

        <div className="canvas-container w-[90%] h-[95%] bg-white shadow-lg mx-5 rounded-lg">
          <canvas
            className="w-full h-full touch-none"
            ref={canvas}
            onPointerDown={onPointerDown}
            onPointerUp={onPointerUp}
            onPointerMove={onPointerMove}
            style={{
              cursor: hoverCursor
                ? hoverCursor
                : cursorStyle
                  ? `url(${cursorStyle}) 0 32, auto`
                  : "default",
            }}
          ></canvas>
        </div>
      </div>
    </>
  );
}

export default App;
