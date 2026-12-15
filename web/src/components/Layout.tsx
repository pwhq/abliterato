import type { ReactNode } from "react";
import { Footer } from "./Footer";
import { Nav } from "./Nav";
import { useReveal } from "./useReveal";

export function Layout({ children }: { children: ReactNode }): React.JSX.Element {
  useReveal();
  return (
    <div className="site-shell">
      <Nav />
      <main>{children}</main>
      <Footer />
    </div>
  );
}
