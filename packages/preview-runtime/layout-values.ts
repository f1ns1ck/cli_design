// Values accepted by both the inspector and the TSX editor. No free-form CSS.
export const itemAlignment = [
  "normal", "stretch", "start", "center", "end", "flex-start", "flex-end", "baseline",
] as const;
export const distribution = [
  "normal", "flex-start", "center", "flex-end", "space-between", "space-around",
  "space-evenly", "start", "end", "stretch",
] as const;
export const directions = ["row", "column", "row-reverse", "column-reverse"] as const;
export const wrapping = ["nowrap", "wrap", "wrap-reverse"] as const;
export const flow = ["row", "column", "dense", "row dense", "column dense"] as const;
export const imageFits = ["cover", "contain", "fill", "none", "scale-down"] as const;
export const trackList = /^repeat\(([1-9]|1[0-2]), (?:1fr|auto|minmax\(0, 1fr\))\)$/;
export const placement = /^(?:auto|1 \/ -1|(?:span )?(?:[1-9]|1[0-2])|(?:[1-9]|1[0-2]) \/ span (?:[1-9]|1[0-2]))$/;
export const basis = /^(?:auto|content|min-content|max-content|fit-content|(?:0|[1-9]\d{0,2}|[1-4]\d{3}|5000)px|(?:100|[0-9]{1,2})%)$/;
export const autoTrack = /^(?:auto|min-content|max-content|1fr|(?:0|[1-9]\d{0,2}|[1-4]\d{3}|5000)px)$/;
