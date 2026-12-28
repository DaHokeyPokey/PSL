import { ShortOnPhones } from "./ShortOnPhones";

export interface Step {
  long: string;
  note: string;
  short: string;
  state: "done" | "now" | "bad" | "";
}

// The mockups' .msteps, one column a step: a match's steps (#733) and the playoffs' (#746).
export function Steps({ steps }: { steps: Step[] }) {
  return (
    <ol aria-label="Steps" className="psl-match-steps">
      {steps.map((step, index) => (
        <li
          aria-current={step.state === "now" ? "step" : undefined}
          className={step.state ? `is-${step.state}` : undefined}
          key={step.short}
        >
          <i aria-hidden="true">{step.state === "done" ? "✓" : index + 1}</i>
          <span>
            <b>
              <ShortOnPhones short={step.short}>{step.long}</ShortOnPhones>
            </b>
            <small>{step.note}</small>
          </span>
        </li>
      ))}
    </ol>
  );
}
