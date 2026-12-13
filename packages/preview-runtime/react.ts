import "./select";
import React from "react";
import { createRoot } from "react-dom/client";
Object.assign(window, {
  React,
  renderCanvas: (Page: React.ComponentType) =>
    createRoot(document.getElementById("root")!).render(
      React.createElement(Page),
    ),
});
