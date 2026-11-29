import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export interface DxfViewerProps {
  dxfContent: string;
  fileName?: string;
  height?: number | string;
}

type DxfEntity =
  | {
      type: "LINE";
      layer: string;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
    }
  | {
      type: "POLYLINE";
      layer: string;
      closed: boolean;
      points: Array<{ x: number; y: number }>;
    }
  | {
      type: "ARC";
      layer: string;
      cx: number;
      cy: number;
      r: number;
      startDeg: number;
      endDeg: number;
    }
  | {
      type: "CIRCLE";
      layer: string;
      cx: number;
      cy: number;
      r: number;
    }
  | {
      type: "POINT";
      layer: string;
      x: number;
      y: number;
    }
  | {
      type: "TEXT";
      layer: string;
      x: number;
      y: number;
      height: number;
      rotationDeg: number;
      text: string;
    };

interface ParsedDxfData {
  entities: DxfEntity[];
  layerColors: Map<string, string>;
  bounds: {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    centerX: number;
    centerY: number;
    spanX: number;
    spanY: number;
  } | null;
}

function aciToHex(aci: number): string {
  switch (Math.abs(aci)) {
    case 1:
      return "#f87171"; // Red
    case 2:
      return "#facc15"; // Yellow
    case 3:
      return "#4ade80"; // Green
    case 4:
      return "#22d3ee"; // Cyan
    case 5:
      return "#60a5fa"; // Blue
    case 6:
      return "#e879f9"; // Magenta
    case 8:
    case 9:
      return "#94a3b8"; // Gray
    case 7:
    default:
      return "#f8fafc"; // White
  }
}

function parseDxfAscii(raw: string): ParsedDxfData {
  const lines = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const pairs: Array<{ code: number; value: string }> = [];

  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number.parseInt(lines[i].trim(), 10);
    const value = lines[i + 1].trim();
    if (!Number.isNaN(code)) {
      pairs.push({ code, value });
    }
  }

  const layerColors = new Map<string, string>();
  const entities: DxfEntity[] = [];

  let section = "";
  let inTablesLayer = false;
  let currentLayerName = "";

  let inEntities = false;
  let entityType = "";
  let entityLayer = "0";
  let x1 = 0;
  let y1 = 0;
  let x2 = 0;
  let y2 = 0;
  let radius = 0;
  let startDeg = 0;
  let endDeg = 360;
  let textHeight = 1;
  let rotationDeg = 0;
  let textValue = "";
  let flags70 = 0;
  let polyPoints: Array<{ x: number; y: number }> = [];
  let pendingX: number | null = null;
  let inPolylineBlock = false;
  let polylineLayer = "0";
  let polylineClosed = false;
  let polylineVertices: Array<{ x: number; y: number }> = [];
  let inVertex = false;
  let vx = 0;
  let vy = 0;

  const flushEntity = () => {
    if (!entityType) return;
    if (entityType === "LINE") {
      entities.push({ type: "LINE", layer: entityLayer, x1, y1, x2, y2 });
    } else if (entityType === "LWPOLYLINE") {
      if (pendingX !== null) {
        polyPoints.push({ x: pendingX, y: 0 });
        pendingX = null;
      }
      if (polyPoints.length >= 2) {
        entities.push({
          type: "POLYLINE",
          layer: entityLayer,
          closed: (flags70 & 1) === 1,
          points: polyPoints,
        });
      }
    } else if (entityType === "ARC") {
      entities.push({
        type: "ARC",
        layer: entityLayer,
        cx: x1,
        cy: y1,
        r: radius,
        startDeg,
        endDeg,
      });
    } else if (entityType === "CIRCLE") {
      entities.push({
        type: "CIRCLE",
        layer: entityLayer,
        cx: x1,
        cy: y1,
        r: radius,
      });
    } else if (entityType === "POINT") {
      entities.push({ type: "POINT", layer: entityLayer, x: x1, y: y1 });
    } else if (entityType === "TEXT" || entityType === "MTEXT") {
      if (textValue.length > 0) {
        entities.push({
          type: "TEXT",
          layer: entityLayer,
          x: x1,
          y: y1,
          height: textHeight,
          rotationDeg,
          text: textValue.replace(/\\P/gi, " "),
        });
      }
    }
    entityType = "";
  };

  const resetEntityFields = () => {
    entityLayer = "0";
    x1 = 0;
    y1 = 0;
    x2 = 0;
    y2 = 0;
    radius = 0;
    startDeg = 0;
    endDeg = 360;
    textHeight = 1;
    rotationDeg = 0;
    textValue = "";
    flags70 = 0;
    polyPoints = [];
    pendingX = null;
  };

  for (let i = 0; i < pairs.length; i++) {
    const { code, value } = pairs[i];

    if (code === 0 && value === "SECTION") {
      const next = pairs[i + 1];
      if (next && next.code === 2) {
        section = next.value.toUpperCase();
        inEntities = section === "ENTITIES";
        i += 1;
      }
      continue;
    }

    if (code === 0 && value === "ENDSEC") {
      flushEntity();
      if (inPolylineBlock && polylineVertices.length >= 2) {
        entities.push({
          type: "POLYLINE",
          layer: polylineLayer,
          closed: polylineClosed,
          points: polylineVertices,
        });
      }
      inPolylineBlock = false;
      inVertex = false;
      inTablesLayer = false;
      inEntities = false;
      section = "";
      continue;
    }

    if (section === "TABLES") {
      if (code === 0 && value === "LAYER") {
        inTablesLayer = true;
        currentLayerName = "";
        continue;
      }
      if (code === 0 && value === "ENDTAB") {
        inTablesLayer = false;
        continue;
      }
      if (inTablesLayer) {
        if (code === 2) {
          currentLayerName = value;
        } else if (code === 62 && currentLayerName) {
          const aci = Number.parseInt(value, 10);
          if (!Number.isNaN(aci)) {
            layerColors.set(currentLayerName, aciToHex(aci));
          }
        }
      }
      continue;
    }

    if (!inEntities) continue;

    if (code === 0) {
      if (inVertex) {
        polylineVertices.push({ x: vx, y: vy });
        inVertex = false;
      }

      if (value === "SEQEND") {
        if (inPolylineBlock && polylineVertices.length >= 2) {
          entities.push({
            type: "POLYLINE",
            layer: polylineLayer,
            closed: polylineClosed,
            points: polylineVertices,
          });
        }
        inPolylineBlock = false;
        polylineVertices = [];
        entityType = "";
        continue;
      }

      if (inPolylineBlock && value === "VERTEX") {
        inVertex = true;
        vx = 0;
        vy = 0;
        continue;
      }

      flushEntity();
      resetEntityFields();

      if (value === "POLYLINE") {
        inPolylineBlock = true;
        polylineLayer = "0";
        polylineClosed = false;
        polylineVertices = [];
        entityType = "POLYLINE";
      } else {
        entityType = value.toUpperCase();
      }
      continue;
    }

    if (inVertex) {
      if (code === 10) vx = Number.parseFloat(value) || 0;
      else if (code === 20) vy = Number.parseFloat(value) || 0;
      continue;
    }

    if (inPolylineBlock && entityType === "POLYLINE") {
      if (code === 8) polylineLayer = value || "0";
      else if (code === 70) {
        const f = Number.parseInt(value, 10) || 0;
        polylineClosed = (f & 1) === 1;
      }
      continue;
    }

    if (!entityType) continue;

    if (code === 8) {
      entityLayer = value || "0";
    } else if (code === 70) {
      flags70 = Number.parseInt(value, 10) || 0;
    } else if (entityType === "LWPOLYLINE") {
      if (code === 10) {
        if (pendingX !== null) {
          polyPoints.push({ x: pendingX, y: 0 });
        }
        pendingX = Number.parseFloat(value) || 0;
      } else if (code === 20) {
        const py = Number.parseFloat(value) || 0;
        polyPoints.push({ x: pendingX ?? 0, y: py });
        pendingX = null;
      }
    } else {
      switch (code) {
        case 10:
          x1 = Number.parseFloat(value) || 0;
          break;
        case 20:
          y1 = Number.parseFloat(value) || 0;
          break;
        case 11:
          x2 = Number.parseFloat(value) || 0;
          break;
        case 21:
          y2 = Number.parseFloat(value) || 0;
          break;
        case 40:
          radius = Number.parseFloat(value) || 0;
          textHeight = radius || 1;
          break;
        case 50:
          startDeg = Number.parseFloat(value) || 0;
          rotationDeg = startDeg;
          break;
        case 51:
          endDeg = Number.parseFloat(value) || 0;
          break;
        case 1:
        case 3:
          textValue += value;
          break;
      }
    }
  }

  flushEntity();

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  const expand = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };

  for (const ent of entities) {
    if (ent.type === "LINE") {
      expand(ent.x1, ent.y1);
      expand(ent.x2, ent.y2);
    } else if (ent.type === "POLYLINE") {
      for (const pt of ent.points) expand(pt.x, pt.y);
    } else if (ent.type === "CIRCLE") {
      expand(ent.cx - ent.r, ent.cy - ent.r);
      expand(ent.cx + ent.r, ent.cy + ent.r);
    } else if (ent.type === "ARC") {
      // Inclui os extremos do arco e caixa segura limitada
      const sRad = (ent.startDeg * Math.PI) / 180;
      const eRad = (ent.endDeg * Math.PI) / 180;
      expand(ent.cx + ent.r * Math.cos(sRad), ent.cy + ent.r * Math.sin(sRad));
      expand(ent.cx + ent.r * Math.cos(eRad), ent.cy + ent.r * Math.sin(eRad));
      const midDeg =
        ent.endDeg >= ent.startDeg
          ? (ent.startDeg + ent.endDeg) / 2
          : (ent.startDeg + ent.endDeg + 360) / 2;
      const mRad = (midDeg * Math.PI) / 180;
      expand(ent.cx + ent.r * Math.cos(mRad), ent.cy + ent.r * Math.sin(mRad));
    } else if (ent.type === "POINT" || ent.type === "TEXT") {
      expand(ent.x, ent.y);
    }
  }

  if (
    !Number.isFinite(minX) ||
    !Number.isFinite(minY) ||
    !Number.isFinite(maxX) ||
    !Number.isFinite(maxY)
  ) {
    return { entities, layerColors, bounds: null };
  }

  const spanX = Math.max(maxX - minX, 1);
  const spanY = Math.max(maxY - minY, 1);

  return {
    entities,
    layerColors,
    bounds: {
      minX,
      minY,
      maxX,
      maxY,
      centerX: (minX + maxX) / 2,
      centerY: (minY + maxY) / 2,
      spanX,
      spanY,
    },
  };
}

export default function DxfViewer({
  dxfContent,
  fileName,
  height = 440,
}: DxfViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [showTexts, setShowTexts] = useState(true);
  const [zoomFactor, setZoomFactor] = useState(1);
  const [panOffset, setPanOffset] = useState({ x: 0, y: 0 });
  const [canvasSize, setCanvasSize] = useState({ width: 640, height: 400 });

  const dragRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  }>({
    active: false,
    startX: 0,
    startY: 0,
    originX: 0,
    originY: 0,
  });

  const parsed = useMemo(() => parseDxfAscii(dxfContent), [dxfContent]);

  const handleResetView = useCallback(() => {
    setZoomFactor(1);
    setPanOffset({ x: 0, y: 0 });
  }, []);

  // Reseta câmera quando um novo arquivo DXF é carregado
  useEffect(() => {
    handleResetView();
  }, [dxfContent, handleResetView]);

  // Observa tamanho do container para redimensionar o canvas de forma responsiva
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setCanvasSize({
          width: Math.floor(rect.width),
          height: Math.floor(rect.height),
        });
      }
    };

    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Zoom com roda do mouse centrado no ponteiro (listener não-passivo)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const factor = event.deltaY < 0 ? 1.16 : 1 / 1.16;
      const rect = canvas.getBoundingClientRect();
      const cursorX = event.clientX - rect.left - rect.width / 2;
      const cursorY = event.clientY - rect.top - rect.height / 2;

      setZoomFactor((prevZoom) => {
        const nextZoom = Math.min(40, Math.max(0.2, prevZoom * factor));
        const ratio = nextZoom / prevZoom;
        setPanOffset((prevPan) => ({
          x: cursorX - (cursorX - prevPan.x) * ratio,
          y: cursorY - (cursorY - prevPan.y) * ratio,
        }));
        return nextZoom;
      });
    };

    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, []);

  // Desenho do DXF no Canvas 2D
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const width = canvasSize.width;
    const heightPx = canvasSize.height;

    canvas.width = Math.max(1, Math.floor(width * dpr));
    canvas.height = Math.max(1, Math.floor(heightPx * dpr));

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Fundo CAD escuro contrastante
    ctx.fillStyle = "#0b1120";
    ctx.fillRect(0, 0, width, heightPx);

    // Grade sutil de referência
    ctx.strokeStyle = "rgba(148, 163, 184, 0.08)";
    ctx.lineWidth = 1;
    const gridStep = 40;
    for (let gx = 0; gx < width; gx += gridStep) {
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, heightPx);
      ctx.stroke();
    }
    for (let gy = 0; gy < heightPx; gy += gridStep) {
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(width, gy);
      ctx.stroke();
    }

    if (!parsed.bounds || parsed.entities.length === 0) {
      return;
    }

    const { centerX, centerY, spanX, spanY } = parsed.bounds;
    const padding = 44;
    const baseScale = Math.min(
      Math.max(1, width - padding * 2) / spanX,
      Math.max(1, heightPx - padding * 2) / spanY,
    );
    const scale = baseScale * zoomFactor;

    const toScreenX = (worldX: number) =>
      width / 2 + panOffset.x + (worldX - centerX) * scale;
    const toScreenY = (worldY: number) =>
      heightPx / 2 + panOffset.y - (worldY - centerY) * scale;

    const getColor = (layer: string) =>
      parsed.layerColors.get(layer) ?? "#f8fafc";

    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    for (const ent of parsed.entities) {
      const color = getColor(ent.layer);
      ctx.strokeStyle = color;
      ctx.fillStyle = color;

      if (ent.type === "LINE") {
        ctx.lineWidth = ent.layer.includes("CONTORNO") ? 2 : 1.3;
        ctx.beginPath();
        ctx.moveTo(toScreenX(ent.x1), toScreenY(ent.y1));
        ctx.lineTo(toScreenX(ent.x2), toScreenY(ent.y2));
        ctx.stroke();
      } else if (ent.type === "POLYLINE") {
        if (ent.points.length < 2) continue;
        ctx.lineWidth = ent.layer.includes("CONTORNO") ? 2 : 1.5;
        ctx.beginPath();
        ctx.moveTo(toScreenX(ent.points[0].x), toScreenY(ent.points[0].y));
        for (let i = 1; i < ent.points.length; i++) {
          ctx.lineTo(toScreenX(ent.points[i].x), toScreenY(ent.points[i].y));
        }
        if (ent.closed) ctx.closePath();
        ctx.stroke();
      } else if (ent.type === "ARC") {
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(
          toScreenX(ent.cx),
          toScreenY(ent.cy),
          Math.max(0.5, ent.r * scale),
          (-ent.startDeg * Math.PI) / 180,
          (-ent.endDeg * Math.PI) / 180,
          true,
        );
        ctx.stroke();
      } else if (ent.type === "CIRCLE") {
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(
          toScreenX(ent.cx),
          toScreenY(ent.cy),
          Math.max(0.5, ent.r * scale),
          0,
          Math.PI * 2,
        );
        ctx.stroke();
      } else if (ent.type === "POINT") {
        const px = toScreenX(ent.x);
        const py = toScreenY(ent.y);
        ctx.beginPath();
        ctx.arc(px, py, 2.5, 0, Math.PI * 2);
        ctx.fill();
      } else if (ent.type === "TEXT" && showTexts) {
        const fontSize = Math.min(15, Math.max(9, ent.height * scale));
        if (fontSize < 6) continue;
        const tx = toScreenX(ent.x);
        const ty = toScreenY(ent.y);
        ctx.save();
        ctx.translate(tx, ty);
        if (ent.rotationDeg !== 0) {
          ctx.rotate((-ent.rotationDeg * Math.PI) / 180);
        }
        ctx.font = `600 ${fontSize.toFixed(1)}px "Poppins", sans-serif`;
        ctx.textBaseline = "bottom";
        ctx.fillText(ent.text, 0, 0);
        ctx.restore();
      }
    }
  }, [parsed, canvasSize, zoomFactor, panOffset, showTexts]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      originX: panOffset.x,
      originY: panOffset.y,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragRef.current.active) return;
    setPanOffset({
      x: dragRef.current.originX + (e.clientX - dragRef.current.startX),
      y: dragRef.current.originY + (e.clientY - dragRef.current.startY),
    });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current.active) {
      dragRef.current.active = false;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    }
  };

  return (
    <div
      style={{
        border: "1px solid #1e293b",
        borderRadius: "10px",
        overflow: "hidden",
        backgroundColor: "#0b1120",
      }}
    >
      {/* Barra de controles do visualizador */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: "8px",
          padding: "8px 12px",
          backgroundColor: "#0f172a",
          borderBottom: "1px solid #1e293b",
          color: "#e2e8f0",
          fontSize: "12px",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "8px",
            minWidth: 0,
          }}
        >
          <strong
            style={{
              color: "#f8fafc",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              maxWidth: "240px",
            }}
            title={fileName}
          >
            📐 {fileName || "Pré-visualização DXF"}
          </strong>
          <span style={{ color: "#94a3b8" }}>
            ({parsed.entities.length} entidades · {Math.round(zoomFactor * 100)}
            %)
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
          <button
            type="button"
            onClick={() => setZoomFactor((z) => Math.min(40, z * 1.25))}
            title="Aproximar zoom"
            style={{
              background: "#1e293b",
              color: "#f8fafc",
              border: "1px solid #334155",
              borderRadius: "6px",
              padding: "4px 9px",
              cursor: "pointer",
              fontWeight: 700,
              fontSize: "12px",
            }}
          >
            +
          </button>
          <button
            type="button"
            onClick={() => setZoomFactor((z) => Math.max(0.2, z / 1.25))}
            title="Afastar zoom"
            style={{
              background: "#1e293b",
              color: "#f8fafc",
              border: "1px solid #334155",
              borderRadius: "6px",
              padding: "4px 9px",
              cursor: "pointer",
              fontWeight: 700,
              fontSize: "12px",
            }}
          >
            −
          </button>
          <button
            type="button"
            onClick={handleResetView}
            title="Enquadrar desenho"
            style={{
              background: "#1e293b",
              color: "#f8fafc",
              border: "1px solid #334155",
              borderRadius: "6px",
              padding: "4px 10px",
              cursor: "pointer",
              fontWeight: 600,
              fontSize: "12px",
            }}
          >
            Ajustar
          </button>
          <button
            type="button"
            onClick={() => setShowTexts((prev) => !prev)}
            aria-pressed={showTexts}
            style={{
              background: showTexts ? "#1d4ed8" : "#1e293b",
              color: "#f8fafc",
              border: "1px solid #334155",
              borderRadius: "6px",
              padding: "4px 10px",
              cursor: "pointer",
              fontWeight: 600,
              fontSize: "12px",
            }}
          >
            Textos
          </button>
        </div>
      </div>

      {/* Área do Canvas */}
      <div
        ref={containerRef}
        style={{
          position: "relative",
          width: "100%",
          height: typeof height === "number" ? `${height}px` : height,
          touchAction: "none",
        }}
      >
        {parsed.bounds ? (
          <canvas
            ref={canvasRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            style={{
              display: "block",
              width: "100%",
              height: "100%",
              cursor: "grab",
            }}
          />
        ) : (
          <div
            style={{
              height: "100%",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "#94a3b8",
              fontSize: "14px",
              padding: "20px",
              textAlign: "center",
            }}
          >
            Não foi possível identificar entidades geométricas desenháveis neste
            DXF.
          </div>
        )}
      </div>
    </div>
  );
}
