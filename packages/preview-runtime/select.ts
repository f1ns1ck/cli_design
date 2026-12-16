import { snapDrag, type Rect } from "../canvas-core";

export function install(nonce: string) {
  let enabled = false,
    chosen: HTMLElement | undefined,
    old: string | null = null;
  let content: ChildNode | undefined,
    original = "",
    image: { src: string | null; alt: string | null } | undefined,
    addedPhoto: HTMLImageElement | undefined;
  let drag: { x: number; y: number; dx: number; dy: number } | undefined,
    moved = false;
  let panPointer: number | undefined;
  let textOnly = false;
  const overlay = document.createElement("div");
  overlay.style.cssText =
    "position:fixed;z-index:2147483647;pointer-events:none;outline:4px solid #8672ff;background:#8064ff13;display:none";
  const hover = overlay.cloneNode(false) as HTMLDivElement;
  overlay.dataset.highlight = "selection";
  hover.dataset.highlight = "hover";
  overlay.style.outline = hover.style.outline = "none";
  hover.style.background = "#65afff22";
  overlay.style.background = "transparent";
  document.body.append(overlay, hover);
  function paint(overlay: HTMLElement, target?: HTMLElement) {
    if (!target) {
      overlay.style.display = "none";
      return;
    }
    const r = target.getBoundingClientRect();
    const weight = Math.max(2, Math.min(5, innerWidth / 210));
    overlay.style.boxShadow =
      "inset 0 0 0 " +
      weight +
      "px " +
      (overlay === hover ? "#64b6ff" : "#a48aff");
    Object.assign(overlay.style, {
      display: "block",
      left: r.left + "px",
      top: r.top + "px",
      width: r.width + "px",
      height: r.height + "px",
    });
  }
  const extras = new Map<
    HTMLElement,
    { mark: HTMLElement; old: string | null }
  >();
  const root = document.getElementById("root")!;
  function matches(key: string) {
    return [
      ...root.querySelectorAll<HTMLElement>('[data-canvas-key="' + key + '"]'),
    ];
  }
  let pending = false;
  function layers() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      const list = [],
        counts = new Map<string, number>(),
        depths = new Map<Element, number>();
      for (const node of root.querySelectorAll<HTMLElement>(
        "[data-canvas-key]",
      )) {
        const key = node.dataset.canvasKey!;
        const instance = counts.get(key) ?? 0;
        counts.set(key, instance + 1);
        if (!node.getClientRects().length || node.parentElement?.closest("svg"))
          continue;
        const ancestor = node.parentElement?.closest("[data-canvas-key]");
        const depth = ancestor ? (depths.get(ancestor) ?? -1) + 1 : 0;
        depths.set(node, depth);
        list.push({
          key,
          instance,
          depth,
          tag: node.localName,
          label: (
            node.getAttribute("aria-label") ||
            node.getAttribute("alt") ||
            node.textContent ||
            ""
          )
            .trim()
            .slice(0, 60),
        });
        if (list.length === 300) break;
      }
      parent.postMessage({ kind: "layers", nonce, list }, "*");
    });
  }
  new MutationObserver(layers).observe(root, {
    subtree: true,
    childList: true,
    characterData: true,
  });
  layers();
  const grips = ["e", "s", "se"].map((dir) => {
    const grip = document.createElement("div");
    grip.dataset.resize = dir;
    grip.style.cssText =
      "position:fixed;display:none;width:14px;height:14px;background:white;border:3px solid #9777ff;box-sizing:border-box;border-radius:4px;transform:translate(-50%,-50%);z-index:2147483647;pointer-events:auto;cursor:" +
      dir +
      "-resize";
    document.body.append(grip);
    return grip;
  });
  const guides = ["x", "y"].map((axis) => {
    const line = document.createElement("div");
    line.dataset.guide = axis;
    line.style.cssText =
      "position:fixed;display:none;pointer-events:none;z-index:2147483646;background:#ff65bd";
    document.body.append(line);
    return line;
  });
  let sizing:
    { dir: string; x: number; y: number; w: number; h: number } | undefined;
  let zoom = 1;
  let bounds: Rect;
  let targets: Rect[] = [];

  function beginSnap(element: HTMLElement) {
    parent.postMessage({ kind: "snap-zoom", nonce }, "*");
    const box = (node: Element) => {
      const { left, top, width, height } = node.getBoundingClientRect();
      return { x: left, y: top, w: width, h: height };
    };
    bounds = box(element);
    targets = [{ x: 0, y: 0, w: innerWidth, h: innerHeight }];
    const container = element.parentElement;
    if (!container) return;
    // Snapshot once so a flex/grid reflow cannot chase the dragged edge.
    targets.push(box(container));
    for (const node of Array.from(container.children).slice(0, 120)) {
      if (node === element) continue;
      const rect = box(node);
      if (rect.w || rect.h) targets.push(rect);
    }
  }

  function snap(e: PointerEvent, start: { x: number; y: number }, x: number, y: number) {
    const min = sizing ? 1 : -9999, max = sizing ? 5000 : 9999;
    const result = snapDrag(
      {
        bounds, handle: sizing?.dir, integer: true,
        min: { x: min - x, y: min - y },
        max: { x: max - x, y: max - y },
      },
      targets,
      { x: e.clientX - start.x, y: e.clientY - start.y },
      zoom, e.altKey,
    );
    for (const line of guides) {
      const g = result.guides.find((g) => g.axis === line.dataset.guide);
      if (!g) {
        line.style.display = "none";
        continue;
      }
      const vertical = g.axis === "x";
      Object.assign(line.style, {
        display: "block",
        left: (vertical ? g.pos : g.start) + "px",
        top: (vertical ? g.start : g.pos) + "px",
        width: (vertical ? 1.5 / zoom : g.end - g.start) + "px",
        height: (vertical ? g.end - g.start : 1.5 / zoom) + "px",
      });
    }
    return { x: Math.round(x + result.x), y: Math.round(y + result.y) };
  }

  function endGesture() {
    sizing = undefined;
    drag = undefined;
    targets = [];
    for (const line of guides) line.style.display = "none";
  }
  function highlight(node?: HTMLElement) {
    for (const [el, { mark }] of extras) paint(mark, el);
    paint(overlay, chosen);
    const r = chosen?.getBoundingClientRect();
    for (const grip of grips) {
      const dir = grip.dataset.resize!;
      if (
        !r ||
        extras.size ||
        !r.width ||
        !r.height ||
        r.top >= innerHeight ||
        r.left >= innerWidth ||
        r.bottom <= 0 ||
        r.right <= 0
      ) {
        grip.style.display = "none";
        continue;
      }
      Object.assign(grip.style, {
        display: "block",
        left:
          Math.min(
            innerWidth - 8,
            r.left + r.width * (dir.includes("e") ? 1 : 0.5),
          ) + "px",
        top:
          Math.min(
            innerHeight - 8,
            r.top + r.height * (dir.includes("s") ? 1 : 0.5),
          ) + "px",
      });
    }
    paint(hover, node === chosen ? undefined : node);
  }
  const reset = () => {
    endGesture();
    for (const [el, { old, mark }] of extras) {
      mark.remove();
      if (old === null) el.removeAttribute("style");
      else el.setAttribute("style", old);
    }
    extras.clear();
    if (chosen) {
      if (old === null) chosen.removeAttribute("style");
      else chosen.setAttribute("style", old);
    }
    if (content) content.textContent = original;
    if (chosen instanceof HTMLImageElement && image) {
      for (const key of ["src", "alt"] as const) {
        const value = image[key];
        if (value === null) chosen.removeAttribute(key);
        else chosen.setAttribute(key, value);
      }
    }
    addedPhoto?.remove();
    addedPhoto = undefined;
    content = undefined;
    image = undefined;
    drag = undefined;
    chosen = undefined;
    highlight();
  };
  function inspectStyles(target: HTMLElement) {
    const css = getComputedStyle(target),
      styles: Record<string, string> = {};
    for (const name of "minHeight minWidth position flexGrow visibility overflow paddingTop paddingRight paddingBottom paddingLeft borderTopLeftRadius borderTopRightRadius borderBottomLeftRadius borderBottomRightRadius fontSize fontFamily fontWeight lineHeight letterSpacing textAlign color backgroundColor width height padding margin gap borderRadius borderWidth borderColor borderStyle opacity display flexDirection justifyContent alignItems gridTemplateColumns boxShadow objectFit objectPosition translate".split(
      " ",
    ))
      styles[name] = String((css as any)[name] ?? "").slice(0, 480);
    for (const name of [
      "flexWrap", "flexShrink", "flexBasis", "alignSelf", "order", "rowGap",
      "columnGap", "alignContent", "justifyItems", "justifySelf", "gridAutoRows",
      "gridAutoColumns", "gridTemplateRows", "gridAutoFlow", "gridRow", "gridColumn",
    ] as const) styles[name] = css[name].slice(0, 480);
    for (const axis of ["gridTemplateColumns", "gridTemplateRows"] as const)
      styles[axis + "Specified"] = target.style[axis].slice(0, 480);
    if (target instanceof HTMLImageElement) {
      styles.imageAlt = target.alt.slice(0, 300);
      styles.imageWidth = String(target.naturalWidth);
      styles.imageHeight = String(target.naturalHeight);
    }
    if (target.parentElement) {
      const inherited = getComputedStyle(target.parentElement);
      styles.parentDisplay = inherited.display;
      styles.parentTag = target.parentElement.localName;
      styles.parentFont = inherited.fontFamily.slice(0, 480);
      styles.parentColor = inherited.color;
    }
    for (const axis of ["width", "height"] as const) {
      const specified = target.style[axis];
      styles[axis + "Mode"] = ["100%", "auto", "fit-content"].includes(
        specified,
      )
        ? specified
        : "px";
    }
    return styles;
  }
  function pick(
    target: HTMLElement,
    additive = false,
    reselect = false,
    intent = "",
    x = 0,
    y = 0,
  ) {
    reset();
    chosen = target;
    parent.postMessage({ kind: "snap-zoom", nonce }, "*");
    old = target.getAttribute("style");
    highlight(target);
    const styles = inspectStyles(target);
    const key = target.dataset.canvasKey;
    parent.postMessage(
      {
        kind: "pick",
        intent,
        x,
        y,
        rect: target.getBoundingClientRect().toJSON(),
        additive,
        reselect,
        instance: matches(key!).indexOf(target),
        nonce,
        key,
        styles,
        visible: (target.textContent || "").trim().slice(0, 2000),
        repeat:
          document.querySelectorAll('[data-canvas-key="' + key + '"]').length >
          1,
      },
      "*",
    );
  }
  const target = (event: Event) => {
    const src = event.target as Element;
    const node =
      src?.closest?.<HTMLElement>("svg[data-canvas-key]") ??
      src?.closest?.<HTMLElement>("[data-canvas-key]");
    if (!textOnly) return node;
    return (
      node?.closest<HTMLElement>(
        "p,h1,h2,h3,h4,h5,h6,em,span,b,strong,small,label,button,a,li",
      ) ?? undefined
    );
  };
  window.addEventListener("keydown", (e) => {
    if (enabled && e.isTrusted && !e.repeat && !e.altKey &&
        (e.ctrlKey || e.metaKey) && ["KeyZ", "KeyY"].includes(e.code) &&
        !(e.target as Element).closest("textarea,input,select,[contenteditable]")) {
      e.preventDefault();
      parent.postMessage({kind:"shortcut", nonce, code:e.shiftKey || e.code === "KeyY" ? "Redo" : "Undo"}, "*");
      return;
    }
    if (
      !e.isTrusted ||
      e.repeat ||
      e.ctrlKey ||
      e.altKey ||
      e.metaKey ||
      e.shiftKey
    )
      return;
    if (
      e.code !== "Escape" &&
      (!enabled ||
        (e.target as Element).closest(
          "textarea,input,select,[contenteditable]",
        ))
    )
      return;
    if (/^(Escape|Key[VHTFPROLAGSM])$/.test(e.code))
      parent.postMessage({ kind: "shortcut", nonce, code: e.code }, "*");
  });
  window.addEventListener(
    "pointerdown",
    (e) => {
      if (e.button === 1) {
        e.preventDefault();
        e.stopPropagation();
        panPointer = e.pointerId;
        // Keep receiving the release even when the editor covers the frame.
        if (e.target instanceof Element) e.target.setPointerCapture(e.pointerId);
        parent.postMessage(
          {
            kind: "middle-pan-start",
            nonce,
            screenX: e.screenX,
            screenY: e.screenY,
          },
          "*",
        );
        return;
      }
      moved = false;
      if (
        enabled &&
        chosen &&
        e.button === 0 &&
        grips.includes(e.target as HTMLDivElement)
      ) {
        const grip = e.target as HTMLElement,
          css = getComputedStyle(chosen);
        beginSnap(chosen);
        sizing = {
          dir: grip.dataset.resize!,
          x: e.clientX,
          y: e.clientY,
          w: parseFloat(css.width) || chosen.getBoundingClientRect().width,
          h: parseFloat(css.height) || chosen.getBoundingClientRect().height,
        };
        grip.setPointerCapture(e.pointerId);
        e.preventDefault();
        return;
      }
      if (enabled && e.button === 0) e.preventDefault();
      if (
        !enabled ||
        extras.size ||
        e.shiftKey ||
        !chosen ||
        e.button !== 0 ||
        target(e) !== chosen
      )
        return;
      const [x, y] = getComputedStyle(chosen).translate.split(" ");
      beginSnap(chosen);
      drag = {
        x: e.clientX,
        y: e.clientY,
        dx: parseFloat(x) || 0,
        dy: parseFloat(y) || 0,
      };
      chosen.setPointerCapture(e.pointerId);
      e.preventDefault();
    },
    true,
  );
  window.addEventListener(
    "pointermove",
    (e) => {
      if (panPointer === e.pointerId) {
        if (!(e.buttons & 4)) return endMiddlePan();
        parent.postMessage(
          {
            kind: "middle-pan-move",
            nonce,
            screenX: e.screenX,
            screenY: e.screenY,
          },
          "*",
        );
        return;
      }
      if (!enabled) return;
      if (chosen && sizing) {
        moved = true;
        const { x, y } = snap(e, sizing, sizing.w, sizing.h);
        const width = sizing.dir.includes("e") ? x : undefined;
        const height = sizing.dir.includes("s") ? y : undefined;
        parent.postMessage(
          { kind: "size", nonce, key: chosen.dataset.canvasKey, width, height },
          "*",
        );
        return;
      }
      if (chosen && drag) {
        const dx = e.clientX - drag.x,
          dy = e.clientY - drag.y;
        if (!moved && Math.hypot(dx, dy) * zoom < 3) return;
        moved = true;
        const { x, y } = snap(e, drag, drag.dx, drag.dy);
        chosen.style.translate = x + "px " + y + "px";
        highlight(chosen);
        parent.postMessage(
          { kind: "move", nonce, key: chosen.dataset.canvasKey, x, y, dragging: true },
          "*",
        );
      } else highlight(target(e) ?? chosen);
    },
    true,
  );
  const endMiddlePan = () => {
    if (panPointer === undefined) return;
    panPointer = undefined;
    parent.postMessage({ kind: "middle-pan-end", nonce }, "*");
  };
  window.addEventListener("blur", endMiddlePan);
  window.addEventListener("lostpointercapture", (e) => {
    if (panPointer === e.pointerId) endMiddlePan();
  }, true);
  window.addEventListener(
    "pointerup",
    () => {
      if (moved && chosen && (drag || sizing))
        parent.postMessage({kind:"geometry-end", nonce, key:chosen.dataset.canvasKey}, "*");
      endGesture();
      endMiddlePan();
    },
    true,
  );
  window.addEventListener(
    "pointercancel",
    () => {
      if (moved && chosen && (drag || sizing))
        parent.postMessage({kind:"geometry-end", nonce, key:chosen.dataset.canvasKey}, "*");
      endGesture();
      endMiddlePan();
    },
    true,
  );
  window.addEventListener(
    "dragstart",
    (e) => {
      if (enabled) e.preventDefault();
    },
    true,
  );
  window.addEventListener(
    "pointerout",
    (e) => {
      if (enabled && !e.relatedTarget) highlight(chosen);
    },
    true,
  );
  for (const name of ["dblclick", "contextmenu"] as const)
    window.addEventListener(
      name,
      (e: MouseEvent) => {
        if (!enabled) return;
        const node = target(e);
        if (!node) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        pick(node, false, false, name, e.clientX, e.clientY);
      },
      true,
    );
  window.addEventListener(
    "click",
    (e) => {
      if (!enabled) {
        const to = (e.target as Element).closest<HTMLElement>(
          "[data-design-link]",
        )?.dataset.designLink;
        if (to) {
          e.preventDefault();
          e.stopImmediatePropagation();
          parent.postMessage({ kind: "navigate", nonce, to }, "*");
        }
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      if (moved) return;
      const node = target(e);
      if (e.altKey && e.button === 0) {
        const layer = grips.includes(e.target as HTMLDivElement) ? chosen : node;
        if (layer) return pick(layer, false, false, "comment", e.clientX, e.clientY);
      }
      if (node && (node !== chosen || extras.size || e.shiftKey))
        pick(node, e.shiftKey);
    },
    true,
  );
  window.addEventListener(
    "scroll",
    () => {
      if (enabled) highlight(chosen);
    },
    true,
  );
  window.addEventListener("resize", () => {
    if (enabled) highlight(chosen);
  });
  window.addEventListener("message", (e) => {
    if (e.source !== parent || e.data?.nonce !== nonce) return;
    const m = e.data;
    // The parent supplies the same compiled page bundle as the first srcdoc.
    // Keep the sandbox, picker and scroll position across React commits.
    if (m.type === "update-page") {
      const x = scrollX, y = scrollY;
      reset();
      const committed = new MutationObserver(() => {
        committed.disconnect();
        scrollTo({left:x, top:y, behavior:"instant"});
        layers();
        parent.postMessage({kind:"page-updated", nonce, revision:m.revision}, "*");
      });
      committed.observe(root, {childList:true});
      document.querySelector("style")!.textContent = m.css;
      const script = document.createElement("script");
      script.textContent = m.js;
      document.body.append(script);
      script.remove();
      return;
    }
    if (m.type === "snap-zoom" && Number.isFinite(m.zoom) && m.zoom >= 0.05 && m.zoom <= 8) {
      zoom = m.zoom;
      return;
    }
    if (
      m.type === "probe" &&
      typeof m.x === "number" &&
      typeof m.y === "number"
    ) {
      const prevOv = overlay.style.display;
      const prevHv = hover.style.display;
      overlay.style.display = "none";
      hover.style.display = "none";
      const hit = document.elementFromPoint(m.x, m.y) as HTMLElement | null;
      overlay.style.display = prevOv;
      hover.style.display = prevHv;
      if (!hit || hit === overlay || hit === hover) {
        parent.postMessage(
          {
            kind: "probe-result",
            nonce,
            element: null,
            spaceRect: {
              left: 0,
              top: 0,
              width: innerWidth,
              height: innerHeight,
            },
            guides: [],
          },
          "*",
        );
        return;
      }
      const hr = hit.getBoundingClientRect();
      const container =
        hit.children && hit.children.length > 0
          ? hit
          : (hit.parentElement ?? hit);
      const cr = container.getBoundingClientRect();
      let leftB = Math.max(0, cr.left);
      let topB = Math.max(0, cr.top);
      let rightB = Math.min(innerWidth, cr.left + cr.width);
      let bottomB = Math.min(innerHeight, cr.top + cr.height);
      const guides: Array<{
        left: number;
        top: number;
        width: number;
        height: number;
      }> = [];
      const kids =
        hit.children && hit.children.length > 0
          ? hit.children
          : hit.parentElement?.children;
      if (kids) {
        for (let i = 0; i < kids.length && i < 64; i++) {
          const ch = kids[i] as HTMLElement;
          if (
            !ch ||
            ch === overlay ||
            ch === hover ||
            (ch === hit && container === hit)
          )
            continue;
          const sr = ch.getBoundingClientRect();
          if (sr.width < 2 || sr.height < 2) continue;
          if (guides.length < 24) {
            guides.push({
              left: sr.left,
              top: sr.top,
              width: sr.width,
              height: sr.height,
            });
          }
          const encloses =
            m.x >= sr.left &&
            m.x <= sr.left + sr.width &&
            m.y >= sr.top &&
            m.y <= sr.top + sr.height;
          if (encloses) continue;
          if (m.y >= sr.top && m.y <= sr.top + sr.height) {
            if (sr.left + sr.width <= m.x && sr.left + sr.width > leftB)
              leftB = sr.left + sr.width;
            if (sr.left >= m.x && sr.left < rightB) rightB = sr.left;
          }
          if (m.x >= sr.left && m.x <= sr.left + sr.width) {
            if (sr.top + sr.height <= m.y && sr.top + sr.height > topB)
              topB = sr.top + sr.height;
            if (sr.top >= m.y && sr.top < bottomB) bottomB = sr.top;
          }
        }
      }
      parent.postMessage(
        {
          kind: "probe-result",
          nonce,
          element: {
            tag: hit.tagName.toLowerCase(),
            rect: {
              left: hr.left,
              top: hr.top,
              width: hr.width,
              height: hr.height,
            },
          },
          spaceRect: {
            left: leftB,
            top: topB,
            width: Math.max(0, rightB - leftB),
            height: Math.max(0, bottomB - topB),
          },
          guides,
        },
        "*",
      );
      return;
    }
    if (m.type === "mode") {
      enabled = !!m.enabled;
      if (enabled) layers();
      textOnly = !!m.textOnly;
      reset();
      document.documentElement.style.cursor = enabled
        ? textOnly
          ? "text"
          : "default"
        : "";
    }
    if (enabled && m.type === "layer-pick") {
      const el = matches(m.key)[m.instance];
      if (el) {
        if (!m.restore) el.scrollIntoView({ block: "nearest", inline: "nearest" });
        pick(el, m.additive, m.reselect, m.restore ? "restore" : "");
      }
    }
    if (enabled && chosen && m.type === "group") {
      for (const item of m.items) {
        const el = matches(item.key)[item.instance];
        if (!el || el === chosen || extras.has(el)) continue;
        const mark = overlay.cloneNode(false) as HTMLElement;
        mark.dataset.highlight = "group";
        document.body.append(mark);
        extras.set(el, { mark, old: el.getAttribute("style") });
      }
      highlight();
    }
    if (
      enabled &&
      chosen &&
      m.type === "align" &&
      chosen.parentElement &&
      chosen.dataset.canvasKey === m.key
    ) {
      const r = chosen.getBoundingClientRect(),
        p = chosen.parentElement.getBoundingClientRect();
      const [x, y] = getComputedStyle(chosen)
        .translate.split(" ")
        .map(parseFloat);
      const horizontal = m.index < 3,
        factor = (m.index % 3) / 2;
      parent.postMessage(
        {
          kind: "move",
          nonce,
          key: m.key,
          x: Math.round(
            (x || 0) +
              (horizontal ? p.left - r.left + (p.width - r.width) * factor : 0),
          ),
          y: Math.round(
            (y || 0) +
              (horizontal ? 0 : p.top - r.top + (p.height - r.height) * factor),
          ),
        },
        "*",
      );
    }
    if (
      enabled &&
      chosen &&
      m.type === "computed" &&
      m.key === chosen.dataset.canvasKey
    )
      parent.postMessage(
        { kind: "computed", styles: inspectStyles(chosen), key: m.key, nonce },
        "*",
      );
    if (enabled && chosen && m.type === "reset-size" && m.key === chosen.dataset.canvasKey) {
      const original = document.createElement("div");
      original.style.cssText = old ?? "";
      for (const axis of ["width", "height", "translate"] as const) {
        if (m.axes.includes(axis)) chosen.style[axis] = original.style[axis];
      }
      highlight();
      return;
    }
    if(m.type==="saved-size"){
      for(const node of matches(m.previous)){
        node.dataset.canvasKey=m.key;
        if(node===chosen){
          const saved=document.createElement("div");
          saved.style.cssText=old??"";
          Object.assign(saved.style,m.style);
          old=saved.style.cssText;
        }else Object.assign(node.style,m.style);
      }
      layers();
      highlight();
    }
    if (enabled && chosen && m.type === "preview") {
      for (const el of extras.keys()) Object.assign(el.style, m.style);
      Object.assign(chosen.style, m.style);
      highlight(chosen);
    }
    if (enabled && chosen && m.type === "text") {
      if (!content) {
        content = Array.from(chosen.childNodes).find(
          (n) =>
            n.nodeType === 3 && n.textContent?.trim() === m.previous.trim(),
        );
        original = content?.textContent ?? "";
      }
      if (content) {
        content.textContent = m.value;
        highlight(chosen);
      }
    }
    if (enabled && chosen && m.type === "photo" && chosen.dataset.canvasKey === m.key) {
      if (chosen instanceof HTMLImageElement) {
        image ??= { src: chosen.getAttribute("src"), alt: chosen.getAttribute("alt") };
        if (m.image) chosen.src = m.image;
        if (typeof m.alt === "string") chosen.alt = m.alt;
      } else if (m.insert && m.image) {
        if (!addedPhoto) {
          addedPhoto = document.createElement("img");
          addedPhoto.style.cssText = "width:240px;height:160px;max-width:100%;pointer-events:none";
          chosen.append(addedPhoto);
        }
        if (addedPhoto.getAttribute("src") !== m.image) addedPhoto.src = m.image;
        addedPhoto.alt = m.alt;
        addedPhoto.style.objectFit = m.objectFit;
        addedPhoto.style.objectPosition = m.objectPosition;
      } else if (m.insert) {
        addedPhoto?.remove();
        addedPhoto = undefined;
      }
      highlight(chosen);
    }
    if (enabled && chosen && m.type === "up") {
      const container =
        chosen.parentElement?.closest<HTMLElement>("[data-canvas-key]");
      if (container) pick(container);
    }
  });
}
Object.assign(window, { installCanvasPicker: install });
