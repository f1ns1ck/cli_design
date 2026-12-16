import React from "react";
import "../tokens.css";

const days = [
  [
    ["09:30", "Opening notes", "Hall A"],
    ["11:00", "Type in motion", "Studio"],
    ["14:00", "Making maps", "Hall B"],
  ],
  [
    ["10:00", "Small editions", "Studio"],
    ["12:30", "Print exchange", "Hall A"],
    ["16:00", "Closing talk", "Hall B"],
  ],
];

export default function Event() {
  const [day, setDay] = React.useState(0);
  const [saved, setSaved] = React.useState(false);
  return (
    <main>
      <header>
        <strong>✳ forma</strong>
        <span>Independent design festival</span>
        <button
          data-design-id="save"
          aria-pressed={saved}
          onClick={() => setSaved(!saved)}
        >
          {saved ? "Date saved ✓" : "Save the date ↗"}
        </button>
      </header>
      <section>
        <svg viewBox="-200 -200 400 400" aria-hidden="true">
          {Array.from({ length: 28 }, (_, i) => (
            <ellipse
              key={i}
              cx="0"
              cy="-78"
              rx="47"
              ry="113"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.6"
              transform={`rotate(${(i * 360) / 28})`}
            />
          ))}
        </svg>
        <small>18–19 SEP / EAST PIER</small>
        <h1>
          Forma
          <br />
          Week
        </h1>
        <p>
          Two days of talks and workshops
          <br />
          on print, type and motion.
        </p>
      </section>
      <article>
        <nav>
          <h2>Program</h2>
          {["Fri 18", "Sat 19"].map((name, i) => (
            <button key={i} aria-pressed={day === i} onClick={() => setDay(i)}>
              {name}
            </button>
          ))}
        </nav>
        {days[day].map(([time, title, room]) => (
          <div className="session" key={time}>
            <time>{time}</time>
            <b>{title}</b>
            <span>{room}</span>
          </div>
        ))}
      </article>
    </main>
  );
}
