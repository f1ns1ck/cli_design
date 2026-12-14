import { imageFits } from "../preview-runtime/layout-values";

export type Photo = { data: string; width: number; height: number; name: string };
const mime = ["image/png", "image/jpeg", "image/webp"];

export async function photo(file: File): Promise<Photo> {
  if (!mime.includes(file.type) || !file.size || file.size > 12000000)
    throw Error("Нужен PNG, JPEG или WebP до 12 МБ");
  const image = await createImageBitmap(file).catch(() => {
    throw Error("Не удалось прочитать фото. Выберите другой файл.");
  });
  try {
    const canvas = document.createElement("canvas");
    for (const size of [1600, 1200, 900, 640, 420, 300]) {
      const scale = Math.min(1, size / Math.max(image.width, image.height));
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const ctx = canvas.getContext("2d")!;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL("image/webp", 0.84);
      if (data.length <= 160000 && /^data:image\/(webp|png);base64,/.test(data))
        return { data, width: canvas.width, height: canvas.height, name: file.name };
    }
    throw Error("Слишком большое изображение");
  } finally {
    image.close();
  }
}

export function focalPoint(value: string) {
  const [x, y] = value.split(" ");
  return [x, y].map((v) => /^\d+(\.\d+)?%$/.test(v)
    ? Math.min(100, Math.round(parseFloat(v))) : 50);
}

type ImageOptions = {
  insert: boolean;
  styles: Record<string, string>;
  alt: string;
  recent: Photo[];
  apply: HTMLButtonElement;
  active: () => boolean;
  input: (key: string, title: string, value: string | number, type?: string, options?: string[]) => HTMLLabelElement;
  button: (text: string, click: () => void) => HTMLButtonElement;
  message: (text: string) => void;
  preview: (data: object) => void;
  edit: (patch: Record<string, string>, style: Record<string, string>) => void;
  send: (action: string, params?: Record<string, unknown>) => void;
};

export function imageFields(options: ImageOptions) {
  const { insert, styles, recent, input, button, message, preview, edit, send } = options;
  const section = document.createElement("div");
  section.id = "image-fields";
  section.className = "more-fields";
  const title = document.createElement("h4");
  title.textContent = insert ? "Добавить в контейнер" : "Изображение";
  const file = document.createElement("input");
  file.id = "photo";
  file.type = "file";
  file.accept = mime.join(",");
  file.setAttribute("aria-label", insert ? "Добавить фото" : "Заменить фото");
  const pick = button(insert ? "Выбрать фото" : "Заменить фото", () => file.click());
  pick.id = "choose-photo";
  file.hidden = true;
  file.onclick = () => { file.value = ""; };
  const info = document.createElement("small");
  info.setAttribute("role", "status");
  const initial = !insert && +styles.imageWidth
    ? `${styles.imageWidth} × ${styles.imageHeight} px` : "PNG, JPEG или WebP до 12 МБ";
  info.textContent = initial;
  section.append(title, file, pick, info);
  const altLabel = input("alt", "Описание", options.alt, "text");
  const alt = altLabel.querySelector("input")!;
  alt.maxLength = 300;
  alt.placeholder = "Текст alt";
  const fitLabel = input("objectFit", "Подгонка", insert ? "cover" : styles.objectFit, "text", [...imageFits]);
  const fit = fitLabel.querySelector("select")!;
  const [x, y] = focalPoint(insert ? "50% 50%" : styles.objectPosition);
  const crop = document.createElement("div");
  crop.id = "photo-crop";
  const focusX = input("fx", "Фокус X %", x), focusY = input("fy", "Фокус Y %", y);
  const fx = focusX.querySelector("input")!, fy = focusY.querySelector("input")!;
  const anchors = document.createElement("div");
  anchors.id = "photo-anchors";
  const position = () => `${+fx.value}% ${+fy.value}%`;
  let selected: Photo | undefined;
  const insertData = () => ({
    image: selected?.data, alt: alt.value,
    style: { objectFit: fit.value, objectPosition: position() },
  });
  const add = button("+ Фото", () => {
    if (selected && fx.reportValidity() && fy.reportValidity()) send("insertPhoto", insertData());
  });
  add.id = "insert-photo";
  add.disabled = true;
  const showInsert = () => {
    const { image, alt, style } = insertData();
    preview({ type: "photo", insert: true, image, alt, ...style });
  };
  alt.oninput = () => {
    if (insert) showInsert();
    else {
      edit({ alt: alt.value }, {});
      preview({ type: "photo", alt: alt.value });
    }
  };
  const change = (style: Record<string, string>) => {
    if (insert) showInsert();
    else {
      edit({}, style);
      preview({ type: "preview", style });
    }
  };
  fit.oninput = () => change({ objectFit: fit.value });
  const updateAnchor = () => {
    for (const el of anchors.children)
      el.setAttribute("aria-pressed", String(el.getAttribute("data-position") === position()));
  };
  const refocus = () => {
    if (!fx.validity.valid || !fy.validity.valid) return;
    updateAnchor();
    change({ objectPosition: position() });
  };
  for (const axis of [fx, fy]) {
    axis.min = "0";
    axis.max = "100";
    axis.required = true;
    axis.oninput = refocus;
  }
  for (const y of [0, 50, 100]) for (const x of [0, 50, 100]) {
    const point = button("", () => {
      fx.value = String(x);
      fy.value = String(y);
      refocus();
    });
    point.dataset.position = `${x}% ${y}%`;
    point.title = "Фокус " + point.dataset.position;
    point.setAttribute("aria-label", point.title);
    anchors.append(point);
  }
  updateAnchor();
  crop.append(focusX, focusY, anchors);
  const controls = document.createElement("div");
  controls.hidden = insert;
  controls.append(fitLabel, crop);
  const cancel = button("Отменить вставку", () => {
    selected = undefined;
    file.value = "";
    fx.value = fy.value = "50";
    fit.value = "cover";
    updateAnchor();
    info.textContent = initial;
    controls.hidden = add.disabled = true;
    showInsert();
  });
  if (insert) controls.append(cancel);
  const reuse = document.createElement("div");
  reuse.id = "recent-photos";
  let loading = false;
  function choose(item: Photo) {
    selected = item;
    info.textContent = `${item.name} · ${item.width} × ${item.height} px`;
    controls.hidden = add.disabled = false;
    if (insert) showInsert();
    else {
      edit({ image: item.data }, {});
      preview({ type: "photo", image: item.data });
    }
    message(insert ? "Фото подготовлено · нажмите «+ Фото»" : "Фото подготовлено · примените изменение");
  }
  function thumbnails() {
    reuse.replaceChildren();
    for (const item of recent) {
      const b = button("", () => {
        if (loading) return;
        file.value = "";
        choose(item);
      });
      b.title = "Использовать снова · " + item.name;
      b.setAttribute("aria-label", b.title);
      const img = document.createElement("img");
      img.src = item.data;
      img.alt = "";
      b.append(img);
      reuse.append(b);
    }
  }
  thumbnails();
  file.onchange = async () => {
    const next = file.files?.[0];
    if (!next || loading) return;
    loading = pick.disabled = options.apply.disabled = add.disabled = cancel.disabled = true;
    message("Подготовка фото…");
    try {
      const item = await photo(next);
      if (!options.active()) return;
      recent.splice(0, recent.length, item, ...recent.filter((p) => p.data !== item.data).slice(0, 3));
      thumbnails();
      choose(item);
    } catch (error) {
      if (!options.active()) return;
      file.value = "";
      message(String(error));
    } finally {
      if (options.active()) {
        loading = pick.disabled = options.apply.disabled = cancel.disabled = false;
        add.disabled = !selected;
      }
    }
  };
  section.append(reuse, altLabel, controls);
  if (insert) {
    const actions = document.createElement("div");
    actions.className = "pair";
    actions.append(add, button("+ Текст", () => send("insertText")), button("+ Кнопка", () => send("insertButton")));
    section.append(actions);
  }
  return section;
}
