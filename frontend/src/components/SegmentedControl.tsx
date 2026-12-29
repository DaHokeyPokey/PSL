import type { ReactNode } from "react";

// The mockups' .seg2: a group of buttons, the picked one pressed (#707; was the Season page's Players view toggle).
export function SegmentedControl<T extends string>({
  className,
  label,
  onChange,
  options,
  value
}: {
  className?: string;
  label: string;
  onChange: (value: T) => void;
  options: readonly { label: ReactNode; value: T }[];
  value: T;
}) {
  return (
    <div aria-label={label} className={className ? `psl-season-toggle ${className}` : "psl-season-toggle"} role="group">
      {options.map((option) => (
        <button
          aria-pressed={option.value === value}
          className="psl-season-toggle-button"
          key={option.value}
          onClick={() => onChange(option.value)}
          type="button"
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
