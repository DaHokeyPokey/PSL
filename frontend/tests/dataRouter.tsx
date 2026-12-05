import { createContext, useContext, useState, type ReactNode } from "react";
import { createMemoryRouter, RouterProvider, type InitialEntry } from "react-router-dom";

const RouterChildren = createContext<ReactNode>(null);

function RenderRouterChildren() {
  return <>{useContext(RouterChildren)}</>;
}

// A drop-in for MemoryRouter that builds a data router like App does, so pages can use useBlocker (#361, D-142).
export function MemoryDataRouter({ children, initialEntries }: { children: ReactNode; initialEntries?: InitialEntry[] }) {
  const [router] = useState(() =>
    createMemoryRouter([{ element: <RenderRouterChildren />, path: "*" }], { initialEntries })
  );

  return (
    <RouterChildren.Provider value={children}>
      <RouterProvider router={router} />
    </RouterChildren.Provider>
  );
}
