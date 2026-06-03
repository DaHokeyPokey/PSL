export type MagicSymbolClass =
  | "ms-b"
  | "ms-c"
  | "ms-g"
  | "ms-planeswalker"
  | "ms-r"
  | "ms-tap"
  | "ms-u"
  | "ms-untap"
  | "ms-w"
  | "ms-x";

export type MagicSymbolToneClass =
  | "mana-black"
  | "mana-blue"
  | "mana-commander"
  | "mana-green"
  | "mana-planeswalker"
  | "mana-red"
  | "mana-white";

interface MagicSymbolProps {
  className?: string;
  symbolClass: MagicSymbolClass;
  variant?: "cost" | "glyph";
}

export function MagicSymbol({ className = "", symbolClass, variant = "cost" }: MagicSymbolProps) {
  const wrapperClassName = ["psl-mana-token", className].filter(Boolean).join(" ");
  const variantClassName = variant === "cost" ? "ms-cost" : "";
  const iconClassName = ["ms", symbolClass, variantClassName, "ms-shadow", "psl-mana-icon", "psl-mana-token-icon"]
    .filter(Boolean)
    .join(" ");

  return (
    <span aria-hidden="true" className={wrapperClassName}>
      <i aria-hidden="true" className={iconClassName} />
    </span>
  );
}
