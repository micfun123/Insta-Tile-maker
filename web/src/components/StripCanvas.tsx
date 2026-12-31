import Konva from 'konva';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Group, Image as KImage, Layer as KLayer, Line, Rect, Stage, Text, Transformer } from 'react-konva';
import { imageUrl } from '../api/client';
import { cropFromDrawPosition, imageDrawRect, zoomCropAt } from '../model/crop';
import { allFrames, getFrame, hitTestFrame, refKey, sameRef, setFrame, swapFrames } from '../model/frames';
import { layerBounds, slideAspect, stripWidth, unitPx } from '../model/geometry';
import { computeLayout, resizeDivider, type Divider } from '../model/layoutTree';
import { updateLayer } from '../model/ops';
import { snapBox, snapTargets, snapValue, type SnapTargets } from '../model/snapping';
import type { FrameRef, ImageLayer, Layer, LayoutLayer, ProjectDoc, RectLayer, TextLayer } from '../model/types';
import { blurredCanvas, useFrameImage, useImageElement } from '../lib/imageCache';
import { framedImageRect, radiusPx, sourceCrop, textProps } from '../lib/scene';
import { dpr, isTouchDevice } from '../lib/device';
import { useEditor } from '../store/editor';
import { canvasBridge, useDrag } from '../store/drag';
import { metaMap, useImages } from '../store/session';

Konva.dragDistance = 4;

const PAD_X = 48;
const PAD_TOP = 34;
const PAD_BOTTOM = 18;
const ACCENT = '#ff6b4a';
const LONG_PRESS_MS = 450;

interface View {
  scale: number;
  /** Strip x offset in stage px (PAD_X - scrollLeft). */
  ox: number;
  oy: number;
}

interface SwapState {
  from: FrameRef;
  hash: string;
  x: number;
  y: number;
}

export function StripCanvas() {
  const doc = useEditor((s) => s.doc)!;
  const selectedId = useEditor((s) => s.selectedId);
  const selectedFrame = useEditor((s) => s.selectedFrame);
  const cropTarget = useEditor((s) => s.cropTarget);
  const highlight = useEditor((s) => s.highlight);
  const overlays = useEditor((s) => s.overlays);
  const dropTarget = useDrag((s) => s.dropTarget);
  const byHash = useImages((s) => s.byHash);
  const meta = metaMap(byHash);

  const scrollerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Konva.Stage>(null);
  const contentRef = useRef<Konva.Group>(null);
  const trRef = useRef<Konva.Transformer>(null);
  const [size, setSize] = useState({ w: 800, h: 500 });
  const [zoom, setZoom] = useState(1);
  const scrollLeft = useRef(0);
  const [guides, setGuides] = useState<{ v: number[]; h: number[] }>({ v: [], h: [] });
  const [swap, setSwap] = useState<SwapState | null>(null);
  const touch = useMemo(isTouchDevice, []);

  const fitScale = Math.max(80, size.h - PAD_TOP - PAD_BOTTOM);
  const scale = fitScale * zoom;
  const stripPx = stripWidth(doc) * scale;
  const contentW = stripPx + PAD_X * 2;
  const oy = PAD_TOP + Math.max(0, (size.h - PAD_TOP - PAD_BOTTOM - scale) / 2);
  const viewRef = useRef<View>({ scale, ox: PAD_X, oy });
  viewRef.current = { scale, ox: PAD_X - scrollLeft.current, oy };
  const docRef = useRef(doc);
  docRef.current = doc;
  const u = unitPx(doc.ratio);

  // ---- viewport sizing / scrolling ----
  useLayoutEffect(() => {
    const el = scrollerRef.current!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const applyScroll = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    scrollLeft.current = el.scrollLeft;
    const ox = PAD_X - el.scrollLeft;
    viewRef.current = { ...viewRef.current, ox };
    contentRef.current?.x(ox);
    trRef.current?.forceUpdate();
    contentRef.current?.getLayer()?.batchDraw();
    const v = viewRef.current;
    const centerUnits = (el.clientWidth / 2 - ox) / v.scale;
    useEditor.getState().setFocusSlide(Math.max(0, Math.min(docRef.current.slideCount - 1, Math.floor(centerUnits / slideAspect(docRef.current.ratio)))));
  }, []);

  useEffect(applyScroll, [applyScroll, scale, contentW]);

  /** Changes zoom keeping the strip point under clientX fixed. */
  const zoomAt = useCallback((nextZoom: number, clientX: number) => {
    const el = scrollerRef.current;
    if (!el) return;
    const z = Math.min(5, Math.max(0.35, nextZoom));
    const rect = el.getBoundingClientRect();
    const px = clientX - rect.left;
    const v = viewRef.current;
    const unitsAt = (px - v.ox) / v.scale;
    const newScale = fitScale * z;
    setZoom(z);
    requestAnimationFrame(() => {
      el.scrollLeft = Math.max(0, PAD_X + unitsAt * newScale - px);
      applyScroll();
    });
  }, [fitScale, applyScroll]);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  useEffect(() => {
    canvasBridge.clientToUnits = (cx, cy) => {
      const st = stageRef.current;
      if (!st) return null;
      const r = st.container().getBoundingClientRect();
      if (cx < r.left || cx > r.right || cy < r.top || cy > r.bottom) return null;
      const v = viewRef.current;
      return { x: (cx - r.left - v.ox) / v.scale, y: (cy - r.top - v.oy) / v.scale };
    };
    canvasBridge.scrollToSlide = (i) => {
      const el = scrollerRef.current;
      if (!el) return;
      const v = viewRef.current;
      el.scrollTo({ left: Math.max(0, PAD_X + (i + 0.5) * slideAspect(docRef.current.ratio) * v.scale - el.clientWidth / 2), behavior: 'smooth' });
    };
  }, []);

  // Wheel: vertical wheel scrolls horizontally; ctrl/cmd+wheel (and trackpad pinch) zooms;
  // in crop mode the wheel zooms the image.
  useEffect(() => {
    const el = scrollerRef.current!;
    let cropGestureTimer: ReturnType<typeof setTimeout> | undefined;
    const onWheel = (e: WheelEvent) => {
      const st = useEditor.getState();
      if (st.cropTarget) {
        e.preventDefault();
        if (!cropGestureTimer) st.beginGesture();
        clearTimeout(cropGestureTimer);
        cropGestureTimer = setTimeout(() => {
          cropGestureTimer = undefined;
          useEditor.getState().endGesture();
        }, 350);
        zoomCropByWheel(e.deltaY, e.clientX, e.clientY);
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        zoomAt(zoomRef.current * Math.exp(-e.deltaY * 0.01), e.clientX);
        return;
      }
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoomAt]);

  // Two-finger pinch: zooms the strip (or the image in crop mode).
  useEffect(() => {
    const el = scrollerRef.current!;
    let start: { d: number; z: number; crop: number } | null = null;
    const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const mid = (t: TouchList) => ({ x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 });
    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 2) return;
      stageRef.current?.find('.layer').forEach((n) => n.isDragging() && n.stopDrag());
      const st = useEditor.getState();
      const f = st.cropTarget && st.doc ? getFrame(st.doc, st.cropTarget) : null;
      start = { d: dist(e.touches), z: zoomRef.current, crop: f?.crop.scale ?? 1 };
      if (st.cropTarget) st.beginGesture();
      e.preventDefault();
    };
    const onMove = (e: TouchEvent) => {
      if (!start || e.touches.length !== 2) return;
      e.preventDefault();
      const k = dist(e.touches) / start.d;
      const m = mid(e.touches);
      const st = useEditor.getState();
      if (st.cropTarget) zoomCropTo(start.crop * k, m.x, m.y);
      else zoomAt(start.z * k, m.x);
    };
    const onEnd = (e: TouchEvent) => {
      if (start && e.touches.length < 2) {
        if (useEditor.getState().cropTarget) useEditor.getState().endGesture();
        start = null;
      }
    };
    el.addEventListener('touchstart', onStart, { passive: false });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd);
    el.addEventListener('touchcancel', onEnd);
    return () => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onEnd);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoomAt]);

  // ---- crop helpers ----
  const cropFrameGeom = (st = useEditor.getState()) => {
    if (!st.cropTarget || !st.doc) return null;
    const ref = st.cropTarget;
    const layer = st.doc.layers.find((l) => l.id === ref.layerId);
    const fr = allFrames(st.doc).find((f) => sameRef(f.ref, ref));
    if (!layer || !fr || !fr.imageHash) return null;
    const m = meta.get(fr.imageHash);
    if (!m) return null;
    const origin = layer.type === 'image' ? { x: layer.x, y: layer.y, rotation: layer.rotation } : { x: fr.bounds.x, y: fr.bounds.y, rotation: 0 };
    return { ref, fr, m, origin };
  };

  const zoomCropTo = (newScale: number, clientX: number, clientY: number) => {
    const g = cropFrameGeom();
    if (!g) return;
    const p = canvasBridge.clientToUnits(clientX, clientY) ?? { x: g.origin.x + g.fr.w / 2, y: g.origin.y + g.fr.h / 2 };
    const t = (-g.origin.rotation * Math.PI) / 180;
    const dx = p.x - g.origin.x;
    const dy = p.y - g.origin.y;
    const lx = dx * Math.cos(t) - dy * Math.sin(t);
    const ly = dx * Math.sin(t) + dy * Math.cos(t);
    const crop = zoomCropAt(g.fr.crop, newScale, lx, ly, g.fr.w, g.fr.h, g.m.width, g.m.height);
    useEditor.getState().live((d) => setFrame(d, g.ref, { crop }));
  };
  const zoomCropByWheel = (deltaY: number, cx: number, cy: number) => {
    const g = cropFrameGeom();
    if (!g) return;
    zoomCropTo(g.fr.crop.scale * Math.exp(-deltaY * 0.0025), cx, cy);
  };

  // ---- selection / transformer ----
  const selectedLayer = doc.layers.find((l) => l.id === selectedId) ?? null;
  useEffect(() => {
    const tr = trRef.current;
    const st = stageRef.current;
    if (!tr || !st) return;
    const node = selectedLayer && !cropTarget && !swap ? st.findOne('#' + selectedLayer.id) : null;
    tr.nodes(node ? [node] : []);
    tr.getLayer()?.batchDraw();
  }, [selectedLayer, cropTarget, swap, doc, scale]);

  const snapRef = useRef<SnapTargets | null>(null);

  const onLayerDragStart = (l: Layer) => {
    useEditor.getState().select(l.id);
    snapRef.current = snapTargets(docRef.current, l.id);
  };

  const onLayerDragMove = (l: Layer, e: Konva.KonvaEventObject<DragEvent>) => {
    const node = e.target;
    const v = viewRef.current;
    if (e.evt.shiftKey || !snapRef.current) {
      setGuides({ v: [], h: [] });
      return;
    }
    const x = node.x() / v.scale;
    const y = node.y() / v.scale;
    const b = layerBounds({ x, y, w: l.w, h: l.h, rotation: l.rotation });
    if (l.type === 'text') b.h = node.height() / v.scale;
    const s = snapBox(b, snapRef.current, 8 / v.scale);
    node.position({ x: (x + s.dx) * v.scale, y: (y + s.dy) * v.scale });
    setGuides({ v: s.vertical, h: s.horizontal });
  };

  const onLayerDragEnd = (l: Layer, e: Konva.KonvaEventObject<DragEvent>) => {
    setGuides({ v: [], h: [] });
    const v = viewRef.current;
    const x = e.target.x() / v.scale;
    const y = e.target.y() / v.scale;
    useEditor.getState().commit((d) => updateLayer(d, l.id, { x, y }));
  };

  const onTransformEnd = (l: Layer, node: Konva.Node) => {
    const v = viewRef.current;
    const sx = node.scaleX();
    const sy = node.scaleY();
    node.scale({ x: 1, y: 1 });
    const patch: Partial<Layer> = { x: node.x() / v.scale, y: node.y() / v.scale, rotation: l.type === 'layout' ? 0 : node.rotation() };
    if (l.type === 'text') {
      Object.assign(patch, { w: Math.max(0.02, l.w * sx), fontSize: Math.max(0.005, l.fontSize * sy), h: (node.height() * sy) / v.scale });
    } else {
      Object.assign(patch, { w: Math.max(0.02, l.w * sx), h: Math.max(0.02, l.h * sy) });
    }
    if (l.type === 'layout') node.position({ x: (patch.x as number) * v.scale, y: (patch.y as number) * v.scale });
    useEditor.getState().commit((d) => updateLayer(d, l.id, patch));
    snapRef.current = null;
  };

  const anchorSnap = useCallback((_old: Konva.Vector2d, pos: Konva.Vector2d, evt: MouseEvent | TouchEvent) => {
    if ((evt as MouseEvent)?.shiftKey) return pos;
    const t = snapRef.current ?? (snapRef.current = snapTargets(docRef.current, useEditor.getState().selectedId));
    const v = viewRef.current;
    const st = stageRef.current;
    if (!st) return pos;
    // pos is in absolute (stage) coordinates.
    const ux = (pos.x - v.ox) / v.scale;
    const uy = (pos.y - v.oy) / v.scale;
    const th = 8 / v.scale;
    const sx = snapValue(ux, t.xs, th);
    const sy = snapValue(uy, t.ys, th);
    return { x: sx === null ? pos.x : sx * v.scale + v.ox, y: sy === null ? pos.y : sy * v.scale + v.oy };
  }, []);

  // ---- frame swap drag (layout cells; Alt-drag or long-press on image frames) ----
  const pressRef = useRef<{ ref: FrameRef; hash: string; x: number; y: number; timer?: ReturnType<typeof setTimeout>; mouse: boolean; node: Konva.Node } | null>(null);

  const stagePoint = () => stageRef.current?.getPointerPosition() ?? null;

  const beginSwap = (p: NonNullable<typeof pressRef.current>) => {
    const pt = stagePoint() ?? { x: p.x, y: p.y };
    if (p.node.draggable()) {
      p.node.stopDrag();
      p.node.draggable(false);
      p.node.setAttr('restoreDraggable', true);
    }
    setSwap({ from: p.ref, hash: p.hash, x: pt.x, y: pt.y });
    if (navigator.vibrate) navigator.vibrate(15);
  };

  const onFrameDown = (ref: FrameRef, hash: string | null, e: Konva.KonvaEventObject<MouseEvent | TouchEvent>, isCell: boolean) => {
    if (useEditor.getState().cropTarget) return;
    const pt = stagePoint();
    if (!pt || !hash) return;
    const mouse = e.evt.type.startsWith('mouse');
    if (mouse && (e.evt as MouseEvent).button !== 0) return;
    const p: NonNullable<typeof pressRef.current> = { ref, hash, x: pt.x, y: pt.y, mouse, node: e.target.findAncestor('.layer', true) ?? e.target };
    pressRef.current = p;
    if (mouse && !isCell && (e.evt as MouseEvent).altKey) {
      beginSwap(p);
      return;
    }
    if (!mouse) p.timer = setTimeout(() => pressRef.current === p && beginSwap(p), LONG_PRESS_MS);
  };

  const onStageMove = () => {
    const pt = stagePoint();
    if (!pt) return;
    const p = pressRef.current;
    if (swap) {
      setSwap({ ...swap, x: pt.x, y: pt.y });
      const v = viewRef.current;
      const hit = hitTestFrame(docRef.current, (pt.x - v.ox) / v.scale, (pt.y - v.oy) / v.scale);
      useDrag.getState().setDropTarget(hit && !sameRef(hit.ref, swap.from) ? hit.ref : null);
      return;
    }
    if (!p) return;
    const moved = Math.hypot(pt.x - p.x, pt.y - p.y);
    if (moved > 6) {
      clearTimeout(p.timer);
      // Mouse drag on a layout cell starts a swap; freeform frames move instead.
      if (p.mouse && p.ref.nodeId) beginSwap(p);
      else pressRef.current = null;
    }
  };

  const onStageUp = () => {
    const p = pressRef.current;
    if (p) clearTimeout(p.timer);
    pressRef.current = null;
    if (!swap) return;
    const target = useDrag.getState().dropTarget;
    useDrag.getState().setDropTarget(null);
    stageRef.current?.find('.layer').forEach((n) => {
      if (n.getAttr('restoreDraggable')) {
        n.draggable(true);
        n.setAttr('restoreDraggable', false);
      }
    });
    setSwap(null);
    if (target) {
      useEditor.getState().commit((d) => swapFrames(d, swap.from, target));
      useEditor.getState().select(target.layerId, target.nodeId ? target : null);
    }
  };

  // ---- stage-level events ----
  const onStageDown = (e: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => {
    const t = e.target;
    if (t === stageRef.current || t.name() === 'bg') {
      const st = useEditor.getState();
      if (st.cropTarget) st.setCrop(null);
      else st.select(null);
    }
  };

  const toggleCrop = (ref: FrameRef, hash: string | null) => {
    const st = useEditor.getState();
    if (!hash) {
      st.select(ref.layerId, ref.nodeId ? ref : null);
      return;
    }
    st.setCrop(st.cropTarget && sameRef(st.cropTarget, ref) ? null : ref);
  };

  const common = { scale, meta, touch, onFrameDown, toggleCrop };

  const highlightSet = new Set(highlight);
  const isDropTarget = (ref: FrameRef) => !!dropTarget && sameRef(dropTarget, ref);

  return (
    <div className="relative h-full w-full">
    <div
      ref={scrollerRef}
      className="h-full w-full overflow-x-auto overflow-y-hidden overscroll-x-contain"
      style={{ touchAction: 'pan-x', WebkitOverflowScrolling: 'touch' }}
      onScroll={applyScroll}
      data-testid="strip-scroller"
    >
      <div style={{ width: Math.max(contentW, size.w), height: '100%' }}>
        <div className="sticky left-0 top-0" style={{ width: size.w, height: size.h }}>
          <Stage
            ref={stageRef}
            width={size.w}
            height={size.h}
            onMouseDown={onStageDown}
            onTouchStart={onStageDown}
            onMouseMove={onStageMove}
            onTouchMove={onStageMove}
            onMouseUp={onStageUp}
            onTouchEnd={onStageUp}
            onMouseLeave={() => swap && onStageUp()}
          >
            <KLayer>
              <Group ref={contentRef} x={PAD_X - scrollLeft.current} y={oy}>
                {/* drop shadow under the strip */}
                <Rect name="bg" x={0} y={0} width={stripPx} height={scale} fill="#000" opacity={0.35} shadowBlur={24} shadowColor="#000" shadowOpacity={0.6} listening={false} />
                <Group clipX={0} clipY={0} clipWidth={stripPx} clipHeight={scale}>
                  <Background doc={doc} scale={scale} />
                  {doc.layers.map((l) => {
                    const selected = l.id === selectedId;
                    const drag = {
                      draggable: !cropTarget && !swap && (selected || !touch),
                      onDragStart: () => onLayerDragStart(l),
                      onDragMove: (e: Konva.KonvaEventObject<DragEvent>) => onLayerDragMove(l, e),
                      onDragEnd: (e: Konva.KonvaEventObject<DragEvent>) => onLayerDragEnd(l, e),
                      onTransformEnd: (e: Konva.KonvaEventObject<Event>) => onTransformEnd(l, e.target),
                    };
                    switch (l.type) {
                      case 'rect':
                        return <RectView key={l.id} l={l} doc={doc} selected={selected} {...common} drag={drag} />;
                      case 'text':
                        return <TextView key={l.id} l={l} selected={selected} {...common} drag={drag} />;
                      case 'image':
                        return (
                          <ImageView
                            key={l.id}
                            l={l}
                            doc={doc}
                            selected={selected}
                            warn={highlightSet.has(l.id)}
                            drop={isDropTarget({ layerId: l.id })}
                            dimmed={!!swap && sameRef(swap.from, { layerId: l.id })}
                            {...common}
                            drag={drag}
                          />
                        );
                      case 'layout':
                        return (
                          <LayoutView
                            key={l.id}
                            l={l}
                            doc={doc}
                            selected={selected}
                            selectedFrame={selectedFrame}
                            highlight={highlightSet}
                            dropTarget={dropTarget}
                            swapFrom={swap?.from ?? null}
                            {...common}
                            onTransformEnd={(n) => onTransformEnd(l, n)}
                          />
                        );
                    }
                  })}
                </Group>

                {overlays.dividers && <SlideDividers doc={doc} scale={scale} />}
                {overlays.safeZones && <SafeZones doc={doc} scale={scale} />}
                {overlays.profileGrid && <ProfileGridPreview doc={doc} scale={scale} />}

                {selectedLayer?.type === 'layout' && !cropTarget && (
                  <LayoutChrome l={selectedLayer} doc={doc} scale={scale} u={u} touch={touch} snapRef={snapRef} setGuides={setGuides} />
                )}

                {cropTarget && <CropOverlay target={cropTarget} doc={doc} scale={scale} />}

                {guides.v.map((x, i) => (
                  <Line key={'gv' + i} points={[x * scale, -PAD_TOP, x * scale, scale + PAD_BOTTOM]} stroke={ACCENT} strokeWidth={1} dash={[4, 4]} listening={false} />
                ))}
                {guides.h.map((y, i) => (
                  <Line key={'gh' + i} points={[-PAD_X, y * scale, stripPx + PAD_X, y * scale]} stroke={ACCENT} strokeWidth={1} dash={[4, 4]} listening={false} />
                ))}
              </Group>

              <Transformer
                ref={trRef}
                rotateEnabled={selectedLayer?.type !== 'layout'}
                keepRatio={false}
                flipEnabled={false}
                rotationSnaps={[0, 90, 180, 270]}
                anchorSize={touch ? 18 : 10}
                anchorCornerRadius={touch ? 9 : 2}
                anchorStroke={ACCENT}
                borderStroke={ACCENT}
                anchorFill="#fff"
                anchorStyleFunc={(anchor) => {
                  // ≥44px touch targets without huge visuals.
                  if (touch) anchor.hitStrokeWidth(26);
                }}
                enabledAnchors={
                  selectedLayer?.type === 'text'
                    ? ['middle-left', 'middle-right', 'top-left', 'top-right', 'bottom-left', 'bottom-right']
                    : undefined
                }
                anchorDragBoundFunc={anchorSnap}
                boundBoxFunc={(oldBox, newBox) => (newBox.width < 12 || newBox.height < 12 ? oldBox : newBox)}
                onTransformStart={() => {
                  snapRef.current = snapTargets(docRef.current, useEditor.getState().selectedId);
                }}
              />

              {swap && <SwapGhost swap={swap} />}
            </KLayer>
          </Stage>
        </div>
      </div>
    </div>
      <ZoomControls zoom={zoom} onZoom={(z) => zoomAt(z, (scrollerRef.current?.getBoundingClientRect().left ?? 0) + size.w / 2)} />
    </div>
  );
}

// ---------------------------------------------------------------------------

interface CommonProps {
  scale: number;
  meta: Map<string, { hash: string; width: number; height: number }>;
  touch: boolean;
  onFrameDown: (ref: FrameRef, hash: string | null, e: Konva.KonvaEventObject<MouseEvent | TouchEvent>, isCell: boolean) => void;
  toggleCrop: (ref: FrameRef, hash: string | null) => void;
}

interface DragProps {
  draggable: boolean;
  onDragStart: () => void;
  onDragMove: (e: Konva.KonvaEventObject<DragEvent>) => void;
  onDragEnd: (e: Konva.KonvaEventObject<DragEvent>) => void;
  onTransformEnd: (e: Konva.KonvaEventObject<Event>) => void;
}

const selectLayer = (id: string) => () => useEditor.getState().select(id);

function Background({ doc, scale }: { doc: ProjectDoc; scale: number }) {
  const img = useImageElement(doc.background.blurImage ? imageUrl(doc.background.blurImage, true) : null);
  const W = stripWidth(doc) * scale;
  const blur = img ? blurredCanvas(img) : null;
  let cover = null;
  if (blur) {
    const s = Math.max(W / blur.width, scale / blur.height);
    cover = { x: (W - blur.width * s) / 2, y: (scale - blur.height * s) / 2, width: blur.width * s, height: blur.height * s };
  }
  return (
    <>
      <Rect name="bg" width={W} height={scale} fill={doc.background.color} preventDefault={false} />
      {blur && cover && <KImage name="bg" image={blur} {...cover} preventDefault={false} />}
    </>
  );
}

function RectView({ l, doc, scale, selected, touch, drag }: CommonProps & { l: RectLayer; doc: ProjectDoc; selected: boolean; drag: DragProps }) {
  return (
    <Rect
      id={l.id}
      name="layer"
      x={l.x * scale}
      y={l.y * scale}
      width={l.w * scale}
      height={l.h * scale}
      rotation={l.rotation}
      fill={l.fill}
      cornerRadius={radiusPx(l.cornerRadius, scale, doc.ratio)}
      onMouseDown={selectLayer(l.id)}
      onTap={selectLayer(l.id)}
      preventDefault={!touch || selected}
      {...drag}
    />
  );
}

function TextView({ l, scale, selected, touch, drag }: CommonProps & { l: TextLayer; selected: boolean; drag: DragProps }) {
  return (
    <Text
      id={l.id}
      name="layer"
      {...textProps(l, scale)}
      onMouseDown={selectLayer(l.id)}
      onTap={selectLayer(l.id)}
      onDblClick={() => document.getElementById('text-editor')?.focus()}
      onDblTap={() => document.getElementById('text-editor')?.focus()}
      preventDefault={!touch || selected}
      {...drag}
    />
  );
}

function FramePlaceholder({ w, h, r, active, pd }: { w: number; h: number; r: number; active: boolean; pd: boolean }) {
  const s = Math.max(8, Math.min(w, h) * 0.16);
  return (
    <>
      <Rect width={w} height={h} fill={active ? '#ffe2d9' : '#e9e6e1'} cornerRadius={r} preventDefault={pd} />
      <Rect width={w} height={h} stroke="#b8b2a8" strokeWidth={1} dash={[5, 4]} cornerRadius={r} strokeScaleEnabled={false} listening={false} />
      <Line points={[w / 2 - s / 2, h / 2, w / 2 + s / 2, h / 2]} stroke="#a39d93" strokeWidth={2} lineCap="round" listening={false} />
      <Line points={[w / 2, h / 2 - s / 2, w / 2, h / 2 + s / 2]} stroke="#a39d93" strokeWidth={2} lineCap="round" listening={false} />
    </>
  );
}

function FrameContent({ hash, crop, w, h, r, meta, warn, drop, dimmed, pd }: { hash: string | null; crop: ImageLayer['crop']; w: number; h: number; r: number; meta: CommonProps['meta']; warn: boolean; drop: boolean; dimmed: boolean; pd: boolean }) {
  // Cover-fit and crop zoom draw the image larger than its frame; size by the drawn image.
  const drawn = hash ? framedImageRect(w, h, meta.get(hash), undefined, crop) : null;
  const img = useFrameImage(hash, (drawn ? Math.max(drawn.w, drawn.h) : Math.max(w, h)) * dpr());
  const src = hash && img ? sourceCrop(w, h, img, meta.get(hash), crop) : null;
  return (
    <>
      {img && src ? <KImage image={img} width={w} height={h} crop={src} cornerRadius={r} opacity={dimmed ? 0.35 : 1} preventDefault={pd} /> : <FramePlaceholder w={w} h={h} r={r} active={drop} pd={pd} />}
      {warn && <Rect width={w} height={h} stroke="#ff3b30" strokeWidth={3} strokeScaleEnabled={false} cornerRadius={r} listening={false} />}
      {drop && <Rect width={w} height={h} stroke={ACCENT} strokeWidth={4} fill="rgba(255,107,74,0.15)" strokeScaleEnabled={false} cornerRadius={r} listening={false} />}
    </>
  );
}

function ImageView({ l, doc, scale, meta, selected, touch, warn, drop, dimmed, drag, onFrameDown, toggleCrop }: CommonProps & { l: ImageLayer; doc: ProjectDoc; selected: boolean; warn: boolean; drop: boolean; dimmed: boolean; drag: DragProps }) {
  const ref = { layerId: l.id };
  const w = l.w * scale;
  const h = l.h * scale;
  return (
    <Group
      id={l.id}
      name="layer"
      x={l.x * scale}
      y={l.y * scale}
      rotation={l.rotation}
      onMouseDown={(e) => {
        useEditor.getState().select(l.id);
        onFrameDown(ref, l.imageHash, e, false);
      }}
      onTouchStart={(e) => onFrameDown(ref, l.imageHash, e, false)}
      onTap={selectLayer(l.id)}
      onDblClick={() => toggleCrop(ref, l.imageHash)}
      onDblTap={() => toggleCrop(ref, l.imageHash)}
      {...drag}
    >
      <FrameContent hash={l.imageHash} crop={l.crop} w={w} h={h} r={radiusPx(l.cornerRadius, scale, doc.ratio)} meta={meta} warn={warn} drop={drop} dimmed={dimmed} pd={!touch || selected} />
    </Group>
  );
}

function LayoutView({
  l,
  doc,
  scale,
  meta,
  selected,
  selectedFrame,
  highlight,
  dropTarget,
  swapFrom,
  touch,
  onFrameDown,
  toggleCrop,
  onTransformEnd,
}: CommonProps & {
  l: LayoutLayer;
  doc: ProjectDoc;
  selected: boolean;
  selectedFrame: FrameRef | null;
  highlight: Set<string>;
  dropTarget: FrameRef | null;
  swapFrom: FrameRef | null;
  onTransformEnd: (n: Konva.Node) => void;
}) {
  const res = computeLayout(l, unitPx(doc.ratio));
  const r = radiusPx(l.cornerRadius, scale, doc.ratio);
  return (
    <Group id={l.id} name="layer" x={l.x * scale} y={l.y * scale} onTransformEnd={(e) => onTransformEnd(e.target)}>
      {/* Full-size hit/bounds rect: clicking the margin selects the block. */}
      <Rect width={l.w * scale} height={l.h * scale} fill="rgba(0,0,0,0)" onMouseDown={selectLayer(l.id)} onTap={selectLayer(l.id)} preventDefault={false} />
      {res.frames.map(({ node, rect }) => {
        const ref = { layerId: l.id, nodeId: node.id };
        const isSel = selected && sameRef(selectedFrame, ref);
        return (
          <Group
            key={node.id}
            x={(rect.x - l.x) * scale}
            y={(rect.y - l.y) * scale}
            onMouseDown={(e) => {
              useEditor.getState().select(l.id, ref);
              onFrameDown(ref, node.imageHash, e, true);
            }}
            onTouchStart={(e) => onFrameDown(ref, node.imageHash, e, true)}
            onTap={() => useEditor.getState().select(l.id, ref)}
            onDblClick={() => toggleCrop(ref, node.imageHash)}
            onDblTap={() => toggleCrop(ref, node.imageHash)}
          >
            <FrameContent
              hash={node.imageHash}
              crop={node.crop}
              w={rect.w * scale}
              h={rect.h * scale}
              r={r}
              meta={meta}
              warn={highlight.has(refKey(ref))}
              drop={!!dropTarget && sameRef(dropTarget, ref)}
              dimmed={!!swapFrom && sameRef(swapFrom, ref)}
              pd={!touch}
            />
            {isSel && <Rect width={rect.w * scale} height={rect.h * scale} stroke={ACCENT} strokeWidth={2} cornerRadius={r} listening={false} />}
          </Group>
        );
      })}
      {selected && <Rect width={l.w * scale} height={l.h * scale} stroke={ACCENT} strokeWidth={1} dash={[6, 4]} listening={false} />}
    </Group>
  );
}

/** Divider handles and the move grip for the selected layout block. */
function LayoutChrome({
  l,
  doc,
  scale,
  u,
  touch,
  snapRef,
  setGuides,
}: {
  l: LayoutLayer;
  doc: ProjectDoc;
  scale: number;
  u: number;
  touch: boolean;
  snapRef: React.MutableRefObject<SnapTargets | null>;
  setGuides: (g: { v: number[]; h: number[] }) => void;
}) {
  const res = computeLayout(l, u);
  const base = useRef<{ root: LayoutLayer['root']; d: Divider; start: number } | null>(null);
  const hit = touch ? 44 : 14;
  const gutterU = l.gutter / u;

  const handlePos = (d: Divider) =>
    d.dir === 'row'
      ? { x: (d.rect.x + d.rect.w / 2) * scale - hit / 2, y: d.rect.y * scale, width: hit, height: d.rect.h * scale }
      : { x: d.rect.x * scale, y: (d.rect.y + d.rect.h / 2) * scale - hit / 2, width: d.rect.w * scale, height: hit };

  return (
    <>
      {res.dividers.map((d) => {
        const p = handlePos(d);
        const vertical = d.dir === 'row';
        const pill = vertical ? { x: p.x + hit / 2 - 3, y: p.y + p.height / 2 - 18, width: 6, height: 36 } : { x: p.x + p.width / 2 - 18, y: p.y + hit / 2 - 3, width: 36, height: 6 };
        return (
          <Group key={d.splitId + ':' + d.index}>
            <Rect listening={false} {...pill} fill="#fff" stroke={ACCENT} strokeWidth={1.5} cornerRadius={3} shadowBlur={4} shadowOpacity={0.3} />
            <Rect
              {...p}
              fill="rgba(0,0,0,0.001)"
              draggable
              onMouseEnter={(e) => (e.target.getStage()!.container().style.cursor = vertical ? 'col-resize' : 'row-resize')}
              onMouseLeave={(e) => (e.target.getStage()!.container().style.cursor = '')}
              dragBoundFunc={function (this: Konva.Node, pos) {
                const abs = this.getAbsolutePosition();
                return vertical ? { x: pos.x, y: abs.y } : { x: abs.x, y: pos.y };
              }}
              onDragStart={(e) => {
                useEditor.getState().beginGesture();
                base.current = { root: l.root, d, start: vertical ? e.target.x() : e.target.y() };
              }}
              onDragMove={(e) => {
                const b = base.current;
                if (!b) return;
                const delta = ((vertical ? e.target.x() : e.target.y()) - b.start) / scale;
                const root = resizeDivider(b.root, b.d.splitId, b.d.index, delta, b.d.available, gutterU);
                useEditor.getState().live((dd) => updateLayer(dd, l.id, { root }));
                // Snap the handle back to where the (clamped) divider actually is.
                const cur = useEditor.getState().doc!.layers.find((x) => x.id === l.id) as LayoutLayer;
                const nd = computeLayout(cur, u).dividers.find((x) => x.splitId === b.d.splitId && x.index === b.d.index);
                if (nd) e.target.position(handlePos(nd));
              }}
              onDragEnd={() => {
                base.current = null;
                useEditor.getState().endGesture();
              }}
            />
          </Group>
        );
      })}
      <MoveGrip l={l} doc={doc} scale={scale} touch={touch} snapRef={snapRef} setGuides={setGuides} />
    </>
  );
}

function MoveGrip({ l, doc, scale, touch, snapRef, setGuides }: { l: LayoutLayer; doc: ProjectDoc; scale: number; touch: boolean; snapRef: React.MutableRefObject<SnapTargets | null>; setGuides: (g: { v: number[]; h: number[] }) => void }) {
  const size = touch ? 40 : 26;
  const gx = l.x * scale + (l.w * scale) / 2 - size / 2;
  const gy = l.y * scale - size - 6 < -PAD_TOP + 2 ? l.y * scale + 6 : l.y * scale - size - 6;
  const offset = gy - l.y * scale;
  return (
    <Group
      x={gx}
      y={gy}
      draggable
      onMouseEnter={(e) => (e.target.getStage()!.container().style.cursor = 'move')}
      onMouseLeave={(e) => (e.target.getStage()!.container().style.cursor = '')}
      onDragStart={() => {
        snapRef.current = snapTargets(doc, l.id);
        useEditor.getState().beginGesture();
      }}
      onDragMove={(e) => {
        let x = (e.target.x() + size / 2) / scale - l.w / 2;
        let y = (e.target.y() - offset) / scale;
        if (!e.evt.shiftKey && snapRef.current) {
          const s = snapBox({ x, y, w: l.w, h: l.h }, snapRef.current, 8 / scale);
          x += s.dx;
          y += s.dy;
          setGuides({ v: s.vertical, h: s.horizontal });
        }
        useEditor.getState().live((d) => updateLayer(d, l.id, { x, y }));
        e.target.position({ x: x * scale + (l.w * scale) / 2 - size / 2, y: y * scale + offset });
      }}
      onDragEnd={() => {
        setGuides({ v: [], h: [] });
        useEditor.getState().endGesture();
      }}
    >
      <Rect width={size} height={size} cornerRadius={size / 2} fill={ACCENT} shadowBlur={6} shadowOpacity={0.35} />
      {/* four-way arrow glyph */}
      <Line points={[size / 2, size * 0.22, size / 2, size * 0.78]} stroke="#fff" strokeWidth={2} lineCap="round" listening={false} />
      <Line points={[size * 0.22, size / 2, size * 0.78, size / 2]} stroke="#fff" strokeWidth={2} lineCap="round" listening={false} />
    </Group>
  );
}

/** Crop mode: shows the whole image ghosted; drag to pan, wheel/pinch to zoom. */
function CropOverlay({ target, doc, scale }: { target: FrameRef; doc: ProjectDoc; scale: number }) {
  const byHash = useImages((s) => s.byHash);
  const layer = doc.layers.find((l) => l.id === target.layerId);
  const fr = allFrames(doc).find((f) => sameRef(f.ref, target));
  const img = useFrameImage(fr?.imageHash ?? null, 9999);
  if (!layer || !fr || !fr.imageHash) return null;
  const m = byHash.get(fr.imageHash);
  if (!m) return null;
  const origin = layer.type === 'image' ? { x: layer.x, y: layer.y, rotation: layer.rotation } : { x: fr.bounds.x, y: fr.bounds.y, rotation: 0 };
  const r = imageDrawRect(fr.w, fr.h, m.width, m.height, fr.crop);
  const fw = fr.w * scale;
  const fh = fr.h * scale;
  return (
    <Group x={origin.x * scale} y={origin.y * scale} rotation={origin.rotation}>
      {img && (
        <KImage
          image={img}
          x={r.x * scale}
          y={r.y * scale}
          width={r.w * scale}
          height={r.h * scale}
          opacity={0.4}
          draggable
          onMouseEnter={(e) => (e.target.getStage()!.container().style.cursor = 'grab')}
          onMouseLeave={(e) => (e.target.getStage()!.container().style.cursor = '')}
          onDragStart={() => useEditor.getState().beginGesture()}
          onDragMove={(e) => {
            const crop = cropFromDrawPosition(e.target.x() / scale, e.target.y() / scale, fr.w, fr.h, m.width, m.height, fr.crop.scale);
            useEditor.getState().live((d) => setFrame(d, target, { crop }));
            const nr = imageDrawRect(fr.w, fr.h, m.width, m.height, crop);
            e.target.position({ x: nr.x * scale, y: nr.y * scale });
          }}
          onDragEnd={() => useEditor.getState().endGesture()}
        />
      )}
      <Rect width={fw} height={fh} stroke={ACCENT} strokeWidth={2} listening={false} />
      <Line points={[fw / 3, 0, fw / 3, fh]} stroke="rgba(255,255,255,0.6)" strokeWidth={1} listening={false} />
      <Line points={[(2 * fw) / 3, 0, (2 * fw) / 3, fh]} stroke="rgba(255,255,255,0.6)" strokeWidth={1} listening={false} />
      <Line points={[0, fh / 3, fw, fh / 3]} stroke="rgba(255,255,255,0.6)" strokeWidth={1} listening={false} />
      <Line points={[0, (2 * fh) / 3, fw, (2 * fh) / 3]} stroke="rgba(255,255,255,0.6)" strokeWidth={1} listening={false} />
    </Group>
  );
}

function SwapGhost({ swap }: { swap: SwapState }) {
  const img = useImageElement(imageUrl(swap.hash, true));
  if (!img) return null;
  const s = 84 / Math.max(img.width, img.height);
  return (
    <Group x={swap.x} y={swap.y} listening={false}>
      <KImage image={img} x={(-img.width * s) / 2} y={(-img.height * s) / 2} width={img.width * s} height={img.height * s} opacity={0.85} cornerRadius={6} shadowBlur={12} shadowOpacity={0.5} />
    </Group>
  );
}

function SlideDividers({ doc, scale }: { doc: ProjectDoc; scale: number }) {
  const a = slideAspect(doc.ratio) * scale;
  return (
    <Group listening={false}>
      {Array.from({ length: doc.slideCount }, (_, i) => (
        <Text key={'n' + i} x={i * a} y={-24} width={a} align="center" text={String(i + 1)} fontSize={13} fontStyle="bold" fill="#a8a3b3" />
      ))}
      {Array.from({ length: doc.slideCount - 1 }, (_, i) => (
        <Line key={'d' + i} points={[(i + 1) * a, -8, (i + 1) * a, scale + 8]} stroke="#ffffff" strokeWidth={1} dash={[6, 5]} opacity={0.85} shadowColor="#000" shadowBlur={2} shadowOpacity={0.8} />
      ))}
    </Group>
  );
}

/** Instagram UI overlap: top/bottom edges and the carousel dots area. */
function SafeZones({ doc, scale }: { doc: ProjectDoc; scale: number }) {
  const a = slideAspect(doc.ratio) * scale;
  const inset = 0.05 * scale;
  return (
    <Group listening={false}>
      {Array.from({ length: doc.slideCount }, (_, i) => (
        <Group key={i} x={i * a}>
          <Rect x={inset} y={inset} width={a - 2 * inset} height={scale - 2 * inset} stroke="#38bdf8" strokeWidth={1} dash={[3, 3]} />
          <Rect y={scale * 0.9} width={a} height={scale * 0.1} fill="rgba(56,189,248,0.18)" />
        </Group>
      ))}
    </Group>
  );
}

/** The profile grid shows posts cropped to 3:4; shade what the first slide loses. */
function ProfileGridPreview({ doc, scale }: { doc: ProjectDoc; scale: number }) {
  const a = slideAspect(doc.ratio);
  const visible = Math.min(a, 0.75);
  const side = ((a - visible) / 2) * scale;
  return (
    <Group listening={false}>
      {side > 0.5 && (
        <>
          <Rect x={0} y={0} width={side} height={scale} fill="rgba(0,0,0,0.55)" />
          <Rect x={a * scale - side} y={0} width={side} height={scale} fill="rgba(0,0,0,0.55)" />
        </>
      )}
      <Rect x={side} y={0} width={visible * scale} height={scale} stroke="#facc15" strokeWidth={2} />
      <Text x={side + 6} y={6} text="Profile grid 3:4" fontSize={11} fill="#facc15" />
    </Group>
  );
}

function ZoomControls({ zoom, onZoom }: { zoom: number; onZoom: (z: number) => void }) {
  return (
    <div className="absolute bottom-2 right-2 flex items-center gap-1 rounded-full bg-black/60 px-1 py-1 text-xs text-white backdrop-blur">
      <button className="h-8 w-8 rounded-full hover:bg-white/10" onClick={() => onZoom(zoom / 1.25)} aria-label="Zoom out">
        −
      </button>
      <button className="h-8 min-w-12 rounded-full px-2 hover:bg-white/10" onClick={() => onZoom(1)} aria-label="Fit">
        {Math.round(zoom * 100)}%
      </button>
      <button className="h-8 w-8 rounded-full hover:bg-white/10" onClick={() => onZoom(zoom * 1.25)} aria-label="Zoom in">
        +
      </button>
    </div>
  );
}

