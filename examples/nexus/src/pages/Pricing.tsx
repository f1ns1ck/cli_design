import React from "react";
import Shell from "../components/Shell.tsx";
export default function Pricing() {
  const [annual, set] = React.useState(false);
  const [plan, choose] = React.useState("");
  return (
    <Shell>
      <small>02 / ТАРИФЫ</small>
      <h2>Начните с малого.</h2>
      <button
        className="ghost"
        aria-pressed={annual}
        onClick={() => set(!annual)}
      >
        {annual ? "За год · −20%" : "За месяц"} ⇄
      </button>
      <div className="cards">
        {["Starter", "Team"].map((name, i) => (
          <article key={name}>
            {name}
            <h2>{i ? (annual ? "9 504" : "990") : "0"} ₽</h2>
            <p>{i ? "10 участников · 15 моделей" : "1 участник · 3 модели"}</p>
            <button aria-pressed={plan === name} onClick={() => choose(name)}>
              {plan === name ? "Выбрано ✓" : "Выбрать " + name}
            </button>
          </article>
        ))}
      </div>
    </Shell>
  );
}
