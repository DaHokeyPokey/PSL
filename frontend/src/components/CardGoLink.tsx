import { Link, type LinkProps } from "react-router-dom";

// A card's or panel's "Action ›" link, the mockups' .link; the › is for the eye only (#707; was the Season page's
// Match details link).
export function CardGoLink({ children, className, ...props }: LinkProps) {
  return (
    <Link {...props} className={className ? `psl-card-go-link ${className}` : "psl-card-go-link"}>
      {children}
      <span aria-hidden="true"> ›</span>
    </Link>
  );
}
