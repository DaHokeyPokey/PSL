import { createBrowserRouter, createRoutesFromElements, Route, RouterProvider } from "react-router-dom";

import { AppRoutes } from "../routes/AppRoutes";

// A data router so pages can warn before leaving unsaved changes (useBlocker); every path and guard stays in AppRoutes.
const router = createBrowserRouter(createRoutesFromElements(<Route element={<AppRoutes />} path="*" />));

export function App() {
  return <RouterProvider router={router} />;
}
