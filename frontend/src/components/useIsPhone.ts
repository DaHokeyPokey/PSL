import { useEffect, useState } from "react";

const PHONE_QUERY = "(max-width: 768px)";

// Whether the screen is phone-width, following app.css's phone rules; false where matchMedia is missing. For the Season
// page (#785), the Match page (#792) and the Import window (#794).
export function useIsPhone(): boolean {
  const [isPhone, setIsPhone] = useState(
    () => typeof window.matchMedia === "function" && window.matchMedia(PHONE_QUERY).matches
  );
  useEffect(() => {
    if (typeof window.matchMedia !== "function") {
      return undefined;
    }
    const query = window.matchMedia(PHONE_QUERY);
    const update = () => setIsPhone(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return isPhone;
}
