import type { Project } from "../contracts";

// Each page is rendered in its own #root. Leave inline inspector edits above
// these rules in the cascade and keep all colors local to one editable file.
const styles = {
  editorial: {
    light: ["#faf8f4", "#241f20", "#605653", "#f2eee8", "#cfc5bd", "#ad3024"],
    dark: ["#201b1b", "#fff7eb", "#d2bfb6", "#2e2525", "#574643", "#ff977d"],
    font: 'Georgia, "Times New Roman", serif',
    radius: 0,
    gap: 28,
    css: `
#root header { border-block: 3px double var(--ink); margin-block: 12px; }
#root main { max-width: 78rem; padding: clamp(24px, 6vw, 88px) 6%; }
#root :is(h1,h2,h3) { font-weight: 400; letter-spacing: -.045em; }
#root h1 { font-size: clamp(2.25rem, 6.6vw, 6.5rem); line-height: 1.04; }
#root :is(h1,h2) em { font-style: italic; }
#root :is(header,button,nav,small) { font-family: Arial, sans-serif; letter-spacing: .04em; }
#root p { font-size: 1.125rem; line-height: 1.65; max-width: 52ch; }
#root :is(article,.card) { background: transparent; border: 0; border-top: 1px solid var(--ink); padding-inline: 0; }
#root :is(.cards,.features) { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 20rem), 1fr)); }
@media (min-width: 800px) {
  #root :is(section,.hero,main):has(> h1):has(> p):not(:has(> :is(header,section,nav,footer,.cards))) {
    display: grid; grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr);
    align-content: center; align-items: start; justify-items: start; column-gap: 5%; text-align: left;
  }
  #root :is(section,.hero,main):has(> h1):has(> p) > h1 { grid-column: 1; grid-row: 1 / span 4; margin-top: 0; }
  #root :is(section,.hero,main):has(> h1):has(> p) > :is(small,p,button,a) { grid-column: 2; }
}`,
  },
  signal: {
    light: ["#eef5f1", "#102b28", "#385951", "#fafffc", "#abc6bc", "#006853"],
    dark: ["#091816", "#e5fff3", "#a9c9bf", "#112522", "#305049", "#72efb7"],
    font: 'Consolas, "Courier New", monospace',
    radius: 4,
    gap: 12,
    css: `
#root header { background: var(--panel); border-bottom: 1px solid var(--border); }
#root main, #root:not(:has(main)) { padding: clamp(18px, 3vw, 48px); border-inline-start: 4px solid var(--accent); }
#root :is(section,.hero) { text-align: left; padding-block: clamp(20px, 4vw, 64px); }
#root :is(h1,h2,h3) { font-weight: 700; letter-spacing: -.045em; }
#root h1 { font-size: clamp(2rem, 5vw, 5rem); line-height: 1.1; text-transform: uppercase; }
#root :is(button,.btn,.cta) { padding: 10px 16px; font-size: .875rem; }
#root :is(.cards,.features) { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr)); }
#root :is(article,.card) { padding: 16px; border-top: 3px solid var(--accent); }
@media (min-width: 900px) {
  :is(#root,#root > div:only-child):has(> header:first-child + main:last-child) {
    display: grid; grid-template-columns: clamp(11rem, 20vw, 16rem) minmax(0, 1fr); min-height: 100dvh;
  }
  :is(#root,#root > div:only-child) > header:first-child:has(+ main:last-child) {
    flex-direction: column; align-items: stretch; justify-content: flex-start;
    padding: 32px 16px; gap: 28px; height: auto; border-bottom: none;
  }
  :is(#root,#root > div:only-child) > header:first-child:has(+ main:last-child) nav {
    flex-direction: column; align-items: flex-start; gap: 16px;
  }
}`,
  },
  gallery: {
    light: ["#edf2fc", "#162447", "#455577", "#fcfdff", "#cbd7f1", "#214ecb"],
    dark: ["#101932", "#f2f5ff", "#b8c7ec", "#1a284a", "#33466f", "#9dbbff"],
    font: '"Segoe UI", system-ui, sans-serif',
    radius: 24,
    gap: 22,
    css: `
#root header { max-width: 76rem; margin: 16px auto; width: 94%; padding: 12px 22px; border-radius: var(--radius); background: var(--panel); }
#root main { max-width: 82rem; padding: clamp(20px, 4vw, 64px); }
#root :is(section,.hero,main,div):has(> h1), #root:has(> h1) { text-align: center; justify-items: center; }
#root :is(h1,h2,h3) { font-weight: 800; letter-spacing: -.055em; }
#root h1 { font-size: clamp(2.25rem, 7.2vw, 6rem); line-height: 1.07; max-width: 18ch; margin-inline: auto; }
#root :is(section,.hero,main):has(> h1) > p { max-width: 48ch; margin-inline: auto; font-size: 1.125rem; }
#root :is(button,.btn,.cta) { border-radius: 999px; padding: 14px 26px; }
#root :is(.cards,.features) { display: flex; flex-wrap: wrap; justify-content: center; }
#root :is(article,.card) { flex: 1 1 18rem; text-align: left; border: none; box-shadow: 0 12px 40px #0c2e7514; }
#root :is(article,.card):first-child { flex-grow: 1.4; }
#root :is(figure,img) { border-radius: var(--radius); }`,
  },
};

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function variantStyle(
  preset: keyof typeof styles,
  theme: Project["brief"]["theme"],
  accent?: string,
) {
  const style = styles[preset];
  const [bg, ink, muted, panel, border, primary] = style[theme];
  const light = luminance(accent ?? primary);
  const readable = [bg, panel].every((color) => {
    const surface = luminance(color);
    return (
      (Math.max(light, surface) + 0.05) / (Math.min(light, surface) + 0.05) >=
      4.5
    );
  });
  return `:root {
  color-scheme: ${theme};
  --accent: ${accent ?? primary};
  --on-accent: ${light > 0.179 ? "#000000" : "#ffffff"};
  --accent-text: var(${readable ? "--accent" : "--ink"});
  --bg: ${bg};
  --ink: ${ink};
  --muted: ${muted};
  --panel: ${panel};
  --border: ${border};
  --radius: ${style.radius}px;
  --gap: ${style.gap}px;
  --text: var(--ink); --surface: var(--panel); --primary: var(--accent);
}
body { margin: 0; background: var(--bg); color: var(--ink); }
#root { min-height: 100dvh; background: var(--bg); color: var(--ink); font: 16px/1.5 ${style.font}; }
#root, #root * { box-sizing: border-box; }
#root:not(:has(> :is(header,main,div,section))) { padding: clamp(18px, 5vw, 72px); }
#root > :is(div,section):only-child:not(:has(> :is(header,main))) { padding: clamp(18px, 5vw, 72px); }
#root :is(header,main,.page,.hero), #root > div:only-child { background-color: var(--bg); color: var(--ink); }
#root header { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 5%; }
#root main { margin-inline: auto; min-width: 0; width: 100%; }
#root :is(h1,h2,h3) { font-family: ${style.font}; color: var(--ink); text-wrap: balance; overflow-wrap: anywhere; }
#root h2 { font-size: clamp(1.5rem, 3.6vw, 3rem); line-height: 1.15; }
#root p { color: var(--muted); line-height: 1.55; }
#root :is(a,small,em) { color: var(--accent-text); }
#root :is(button,.btn,.cta) {
  font-family: ${style.font}; font-weight: 600; padding: 12px 20px; max-width: 100%;
  background: var(--accent); color: var(--on-accent); border: 1px solid transparent; border-radius: var(--radius);
}
#root :is(button,.btn):is(.ghost,.secondary) { border-color: var(--border); color: var(--ink); background: var(--panel); }
#root :is(button,a):focus-visible { outline: 3px solid var(--ink); outline-offset: 3px; }
#root :is(.cards,.features) { gap: var(--gap); }
#root :is(article,.card) {
  background: var(--panel); color: var(--ink); border: 1px solid var(--border); border-radius: var(--radius);
  padding: clamp(18px, 3vw, 36px); min-width: 0; box-shadow: none;
}
#root img { max-width: 100%; }
${style.css}
@media (max-width: 767px) {
  #root header { flex-wrap: wrap; height: auto; padding: 12px 16px; }
  #root main { padding-inline: 16px; }
  #root :is(.cards,.features,.hero) { grid-template-columns: minmax(0, 1fr); flex-direction: column; }
  #root :is(.cards,.features) > :is(article,.card) { flex-basis: auto; width: 100%; }
  #root :is(h1,h2) { overflow-wrap: anywhere; }
}
`;
}
