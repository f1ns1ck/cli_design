import React from "react";
import Shell from "../components/Shell.tsx";
export default function Dashboard() {
  const [month, set] = React.useState(false);
  return (
    <Shell>
      <small>03 / АНАЛИТИКА</small>
      <h2>Обзор моделей</h2>
      <article>
        <div className="line">
          <span>Запросы команды</span>
          <button className="ghost" onClick={() => set(!month)}>
            {month ? "30 дней" : "7 дней"} ⇄
          </button>
        </div>
        <h2>
          {month ? "96 012" : "24 810"} <small>↗ {month ? "8" : "12"}%</small>
        </h2>
        <svg viewBox="0 0 800 164" role="img" aria-label="Динамика запросов">
          <defs>
            <linearGradient id="fill" x2="0" y2="1">
              <stop stopColor="#9481ff" stopOpacity=".6" />
              <stop offset="1" stopColor="#9481ff" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path
            d={
              (month
                ? "M0 130 L120 92 240 128 400 40 620 88 800 14"
                : "M0 140 L128 86 256 104 384 48 510 80 660 26 800 45") +
              " V180 H0Z"
            }
            fill="url(#fill)"
            stroke="#b09bff"
            strokeWidth="3"
          />
        </svg>
      </article>
      {["Nexus Core", "Vector Mini", "Atlas"].map((m, i) => (
        <div key={m} className="line row">
          {m}
          <small>● {28 + i * 15} мс</small>
        </div>
      ))}
    </Shell>
  );
}
