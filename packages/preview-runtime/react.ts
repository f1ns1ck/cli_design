import "./select";
import React from "react";
import { createRoot } from "react-dom/client";
const root = createRoot(document.getElementById("root")!);
Object.assign(window, {
  React,
  renderCanvas: (Page: React.ComponentType) =>
    root.render(React.createElement(Page)),
});
