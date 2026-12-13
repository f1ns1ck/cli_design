import React from "react";
import Shell from "../components/Shell.tsx";
export default function Home() {
  const [demo, show] = React.useState(false);
  return (
    <Shell>
      <svg className="wave" viewBox="0 0 740 520" aria-hidden="true">
        <defs>
          <linearGradient id="wave">
            <stop stopColor="#6952ec" stopOpacity="0" />
            <stop offset=".52" stopColor="#9481ff" />
            <stop offset="1" stopColor="#c5eaff" />
          </linearGradient>
        </defs>
        {Array.from({ length: 48 }, (_, i) => (
          <path
            key={i}
            d={`M0 ${280 + i * 4} C220 ${510 - i * 9} 360 ${-240 + i * 14} 780 ${180 + i * 5}`}
            fill="none"
            stroke="url(#wave)"
            strokeWidth="1.5"
          />
        ))}
      </svg>
      <section>
        <small>01 / AI WORKSPACE</small>
        <h1>
          Ваши модели.
          <br />
          <em>Один центр.</em>
        </h1>
        <p>Управляйте доступом, расходами и качеством ответов всей команды.</p>
        <button data-design-id="home-demo" onClick={() => show(!demo)}>
          {demo ? "Закрыть демо" : "Открыть демо ↗"}
        </button>
        {demo && (
          <article role="status">● 3 модели доступны · 24 810 запросов</article>
        )}
      </section>
    </Shell>
  );
}
