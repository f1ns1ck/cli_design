import React from "react";
import "../tokens.css";
export default function Shell({ children }: { children: React.ReactNode }) {
  const [open, set] = React.useState(false);
  return (
    <>
      <header>
        <strong>
          <i>✳</i> Nexus
        </strong>
        <button
          className="ghost"
          aria-expanded={open}
          onClick={() => set(!open)}
        >
          О проекте {open ? "×" : "↗"}
        </button>
      </header>
      {open && (
        <aside>
          Единая среда для работы с ИИ. Все данные в этом демо вымышлены.
        </aside>
      )}
      <main>{children}</main>
    </>
  );
}
