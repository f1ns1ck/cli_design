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
  function highlight(node?: HTMLElement) {
    paint(overlay, chosen);
    paint(hover, node === chosen ? undefined : node);
  }
  const reset = () => {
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
  function pick(target: HTMLElement) {
    reset();
    chosen = target;
    old = target.getAttribute("style");
    highlight(target);
    const css = getComputedStyle(target);
    const styles: Record<string, string> = {};
    for (const name of "fontSize fontFamily fontWeight lineHeight letterSpacing textAlign color backgroundColor width height padding margin gap borderRadius borderWidth borderColor borderStyle opacity display flexDirection justifyContent alignItems gridTemplateColumns boxShadow objectFit objectPosition translate".split(
      " ",
    ))
      styles[name] = (css as any)[name];
    const key = target.dataset.canvasKey;
    parent.postMessage(
      {
        kind: "pick",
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
    if (/^(Escape|Delete|Backspace|Key[VHTFPROLAGSC])$/.test(e.code))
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
      if (!enabled || !chosen || e.button !== 0 || target(e) !== chosen) return;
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
      if (chosen && drag) {
        const dx = e.clientX - drag.x,
          dy = e.clientY - drag.y;
        if (!moved && Math.hypot(dx, dy) < 3) return;
        moved = true;
        const x = Math.round(dx + drag.dx),
          y = Math.round(dy + drag.dy);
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
      drag = undefined;
      endMiddlePan();
    },
    true,
  );
  window.addEventListener(
    "pointercancel",
    () => {
      drag = undefined;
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
  window.addEventListener(
    "click",
    (e) => {
      if (!enabled) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (moved) return;
      const node = target(e);
      if (node && node !== chosen) pick(node);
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
    if (m.type === "probe" && typeof m.x === "number" && typeof m.y === "number") {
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
            spaceRect: { left: 0, top: 0, width: innerWidth, height: innerHeight },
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
          if (!ch || ch === overlay || ch === hover || (ch === hit && container === hit))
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
      textOnly = !!m.textOnly;
      reset();
      document.documentElement.style.cursor = enabled
        ? textOnly
          ? "text"
          : "default"
        : "";
    }
    if (enabled && chosen && m.type === "preview") {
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
