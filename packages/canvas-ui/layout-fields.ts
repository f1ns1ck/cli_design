import {
  autoTrack, basis, directions, distribution, flow, itemAlignment, placement,
  trackList, wrapping,
} from "../preview-runtime/layout-values";

type Field = (key: string, title: string, options?: string[]) => HTMLLabelElement;
type Input = (key: string, title: string, value: string | number, type?: string) => HTMLLabelElement;

export function trackCount(specified: string, computed: string) {
  // A resolved grid includes implicit tracks. Prefer the authored repeat count.
  if (specified === "none" || (computed === "none" && !specified)) return 0;
  const repeat = trackList.exec(specified);
  if (repeat) return Number(repeat[1]);
  const tracks = computed.replace(/\[[^\]]*\]/g, "").trim().split(/\s+/);
  return tracks.length <= 12 && tracks.every((v) => /^\d+(\.\d+)?px$/.test(v))
    ? tracks.length : "";
}

export function layoutFields(
  fields: HTMLElement,
  styles: Record<string, string>,
  style: Record<string, string | number>,
  field: Field,
  input: Input,
  preview: (patch: Record<string, string>) => void,
) {
  const display = fields.querySelector<HTMLSelectElement>("#prop-display")!;
  const section = (id: string) => {
    const el = document.createElement("div");
    el.className = "more-fields layout-fields";
    el.id = id;
    fields.append(el);
    return el;
  };
  const flex = section("layout-flex"), grid = section("layout-grid"),
    shared = section("layout-alignment");
  const custom = (key: string, title: string, pattern: RegExp, examples: string[]) => {
    const value = (styles[key] ?? "").replace(/ \/ auto$/, "");
    const label = input(key, title, value, "text");
    const box = label.lastElementChild as HTMLInputElement;
    const list = document.createElement("datalist");
    list.id = box.id + "-values";
    for (const option of examples) list.append(new Option(option, option));
    box.setAttribute("list", list.id);
    box.placeholder = examples[0];
    box.title = examples.join(", ");
    label.append(list);
    box.oninput = () => {
      const raw = box.value.trim();
      const next = pattern !== placement && /^\d+$/.test(raw) ? raw + "px" : raw;
      box.setCustomValidity(pattern.test(next) ? "" : "Примеры: " + box.title);
      if (!box.validity.valid) return;
      style[key] = next;
      preview({ [key]: next });
    };
    box.onblur = () => {
      if (box.validity.valid) box.value = String(style[key] ?? value);
    };
    return label;
  };
  flex.append(
    field("flexDirection", "Направление", [...directions]),
    field("flexWrap", "Перенос", [...wrapping]),
  );
  for (const [key, id, title] of [
    ["gridTemplateColumns", "columns", "Столбцы"],
    ["gridTemplateRows", "rows", "Строки"],
  ]) {
    const specified = styles[key + "Specified"] ?? "";
    const label = input(id, title, trackCount(specified, styles[key] ?? "none"));
    const count = label.lastElementChild as HTMLInputElement;
    count.min = "0";
    count.max = "12";
    count.placeholder = "Из CSS";
    count.title = "1–12 одинаковых дорожек, 0 — авто";
    const size = document.createElement("select");
    size.id = "prop-" + key;
    size.setAttribute("aria-label", title + " · размер");
    for (const value of ["1fr", "auto", "minmax(0, 1fr)"])
      size.append(new Option(value, value));
    if (trackList.test(specified)) size.value = specified.slice(specified.indexOf(", ") + 2, -1);
    const update = () => {
      if (!count.value || !count.validity.valid) return;
      const value = +count.value ? `repeat(${+count.value}, ${size.value})` : "none";
      style[key] = value;
      preview({ [key]: value });
    };
    count.oninput = update;
    size.oninput = () => {
      if (!Number(count.value)) count.value = "1";
      update();
    };
    const pair = document.createElement("div");
    pair.className = "pair";
    pair.append(label, size);
    grid.append(pair);
  }
  const tracks = ["auto", "1fr", "120px", "min-content", "max-content"];
  grid.append(
    field("gridAutoFlow", "Поток", [...flow]),
    custom("gridAutoRows", "Автострока", autoTrack, tracks),
    custom("gridAutoColumns", "Автостолбец", autoTrack, tracks),
    field("justifyItems", "Ячейки X", [...itemAlignment]),
  );
  const gap = field("gap", "Интервал"), rowGap = field("rowGap", "Интервал Y"),
    columnGap = field("columnGap", "Интервал X");
  const whole = gap.querySelector("input")!;
  const axes = [rowGap, columnGap].map((label) => label.querySelector("input")!);
  if (axes[0].value !== axes[1].value) whole.value = "";
  whole.placeholder = axes[0].value === axes[1].value ? "0" : "Раздельно";
  whole.addEventListener("input", () => {
    if (!whole.value || !whole.validity.valid) return;
    delete style.rowGap;
    delete style.columnGap;
    for (const axis of axes) axis.value = whole.value;
  });
  for (const axis of axes) axis.addEventListener("input", () => {
    if (!axis.value || !axis.validity.valid) return;
    if (style.gap !== undefined) {
      style.rowGap = Number(axes[0].value);
      style.columnGap = Number(axes[1].value);
      delete style.gap;
    }
    whole.value = axes[0].value === axes[1].value ? axis.value : "";
    whole.placeholder = "Раздельно";
  });
  shared.append(
    gap, rowGap, columnGap,
    field("justifyContent", "По оси", [...distribution]),
    field("alignItems", "Поперёк", [...itemAlignment]),
    field("alignContent", "Ряды", [...distribution]),
  );
  const updateMode = () => {
    flex.hidden = !["flex", "inline-flex"].includes(display.value);
    grid.hidden = !["grid", "inline-grid"].includes(display.value);
    shared.hidden = flex.hidden && grid.hidden;
    for (const group of [grid, shared])
      for (const box of group.querySelectorAll("input")) box.disabled = Boolean(group.hidden);
  };
  display.addEventListener("input", updateMode);
  updateMode();

  const parentGrid = ["grid", "inline-grid"].includes(styles.parentDisplay);
  if (!parentGrid && !["flex", "inline-flex"].includes(styles.parentDisplay)) return;
  const child = section("layout-child");
  const h = document.createElement("h4");
  h.textContent = parentGrid ? "Элемент Grid" : "Элемент Flexbox";
  child.append(h);
  if (parentGrid) {
    const places = ["auto", "1 / -1", "span 2", "span 3", "1", "2", "2 / span 2"];
    child.append(
      custom("gridColumn", "Столбец", placement, places),
      custom("gridRow", "Строка", placement, places),
      field("justifySelf", "По X", ["auto", ...itemAlignment]),
    );
  } else {
    child.append(
      field("flexGrow", "Рост"),
      field("flexShrink", "Сжатие"),
      custom("flexBasis", "База", basis, ["auto", "0px", "160px", "50%", "100%", "content"]),
    );
  }
  child.append(
    field("alignSelf", parentGrid ? "По Y" : "Поперёк", ["auto", ...itemAlignment]),
    field("order", "Порядок"),
  );
}
