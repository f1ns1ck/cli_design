export function install(nonce: string) {
  let enabled = false,
    chosen: HTMLElement | undefined,
    old: string | null = null;
  let content: ChildNode | undefined,
    original = "",
    image: string | null = null;
  let drag: { x: number; y: number; dx: number; dy: number } | undefined,
    moved = false;
  let middlePan = false;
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
      "position:fixed;display:none;pointer-events:none;z-index:2147483646;background:#ff65bd;" +
      (axis === "x"
        ? "top:0;width:2px;height:100vh"
        : "left:0;height:2px;width:100vw");
    document.body.append(line);
    return line;
  });
  let sizing:
    { dir: string; x: number; y: number; w: number; h: number } | undefined;
  function endGesture() {
    sizing = undefined;
    drag = undefined;
    for (const line of guides) line.style.display = "none";
  }
  function snap(r: DOMRect, delta: number, vertical: boolean) {
    const from = vertical ? r.top : r.left,
      size = vertical ? r.height : r.width;
    const points = [
      0,
      (vertical ? innerHeight : innerWidth) / 2,
      vertical ? innerHeight : innerWidth,
    ];
    for (const node of Array.from(chosen!.parentElement?.children ?? []).slice(
      0,
      120,
    )) {
      if (node === chosen || !node.getClientRects().length) continue;
      const rect = node.getBoundingClientRect();
      points.push(
        ...(vertical
          ? [rect.top, rect.bottom, (rect.top + rect.bottom) / 2]
          : [rect.left, rect.right, (rect.left + rect.right) / 2]),
      );
    }
    let distance = 5,
      match = 0;
    for (const a of [from, from + size / 2, from + size])
      for (const b of points) {
        const diff = b - a - delta;
        if (Math.abs(diff) < Math.abs(distance)) {
          distance = diff;
          match = b;
        }
      }
    const guide = guides[vertical ? 1 : 0];
    guide.style.display = distance === 5 ? "none" : "block";
    guide.style[vertical ? "top" : "left"] = match + "px";
    return distance === 5 ? 0 : distance;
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
    if (chosen instanceof HTMLImageElement && image !== null)
      chosen.setAttribute("src", image);
    content = undefined;
    image = null;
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
    if (target.parentElement) {
      const inherited = getComputedStyle(target.parentElement);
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
    if (/^(Escape|Key[VHTFPROLAGS])$/.test(e.code))
      parent.postMessage({ kind: "shortcut", nonce, code: e.code }, "*");
  });
  window.addEventListener(
    "pointerdown",
    (e) => {
      if (e.button === 1) {
        e.preventDefault();
        e.stopPropagation();
        middlePan = true;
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
      drag = {
        x: e.clientX,
        y: e.clientY,
        dx: parseInt(x) || 0,
        dy: parseInt(y) || 0,
      };
      chosen.setPointerCapture(e.pointerId);
      e.preventDefault();
    },
    true,
  );
  window.addEventListener(
    "pointermove",
    (e) => {
      if (middlePan) {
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
        const limit = (v: number) => Math.max(1, Math.min(5000, Math.round(v)));
        const width = sizing.dir.includes("e")
          ? limit(sizing.w + e.clientX - sizing.x)
          : undefined;
        const height = sizing.dir.includes("s")
          ? limit(sizing.h + e.clientY - sizing.y)
          : undefined;
        parent.postMessage(
          { kind: "size", nonce, key: chosen.dataset.canvasKey, width, height },
          "*",
        );
        return;
      }
      if (chosen && drag) {
        const dx = e.clientX - drag.x,
          dy = e.clientY - drag.y;
        if (!moved && Math.hypot(dx, dy) < 3) return;
        moved = true;
        let x = Math.round(dx + drag.dx),
          y = Math.round(dy + drag.dy);
        const current = getComputedStyle(chosen).translate.split(" ");
        const r = chosen.getBoundingClientRect();
        x += Math.round(snap(r, x - (parseFloat(current[0]) || 0), false));
        y += Math.round(snap(r, y - (parseFloat(current[1]) || 0), true));
        chosen.style.translate = x + "px " + y + "px";
        highlight(chosen);
        parent.postMessage(
          { kind: "move", nonce, key: chosen.dataset.canvasKey, x, y },
          "*",
        );
      } else highlight(target(e) ?? chosen);
    },
    true,
  );
  const endMiddlePan = () => {
    if (!middlePan) return;
    middlePan = false;
    parent.postMessage({ kind: "middle-pan-end", nonce }, "*");
  };
  window.addEventListener(
    "pointerup",
    () => {
      endGesture();
      endMiddlePan();
    },
    true,
  );
  window.addEventListener(
    "pointercancel",
    () => {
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
        el.scrollIntoView({ block: "nearest", inline: "nearest" });
        pick(el, m.additive, m.reselect);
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
    if (enabled && chosen instanceof HTMLImageElement && m.type === "photo") {
      image ??= chosen.getAttribute("src") ?? "";
      chosen.src = m.image;
    }
    if (enabled && chosen && m.type === "up") {
      const container =
        chosen.parentElement?.closest<HTMLElement>("[data-canvas-key]");
      if (container) pick(container);
    }
  });
}
Object.assign(window, { installCanvasPicker: install });
