export function previewDocument(
  runtime: string,
  js: string,
  css: string,
  bg: string,
  check = "",
) {
  return `<!doctype html><html lang="ru"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'"><style>${css.replace(/<\/style/gi, "<\\/style")}${bg ? "body{background-color:" + bg + "!important}" : ""}</style><body><div id="root"></div><script>${(runtime + ";" + js + ";" + check).replace(/<\/script/gi, "<\\/script")}</script>`;
}
